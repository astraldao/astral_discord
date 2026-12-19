import {validScheduleHistory,recordScheduleChange,eventSnapshot,scheduleRestoration,historyFingerprint} from './schedule-history.js';
import {scheduleShift} from './schedule-shift.js';
import {ScheduleError} from './schedule-errors.js';
import {randomUUID} from 'node:crypto';
import {mkdir,readFile,writeFile,rename,unlink,stat} from 'node:fs/promises';
import {dirname} from 'node:path';
import {scheduleColor,validScheduleColor} from './schedule-colors.js';
import {scheduleHighlights,scheduleWindow} from './schedule-agenda.js';
const LIMIT=2*1024*1024;
const id=x=>typeof x==='string'&&/^[a-zA-Z0-9_-]{1,64}$/.test(x);
const snowflake=x=>typeof x==='string'&&/^\d{17,20}$/.test(x);
const bounded=(x,max,required=true)=>typeof x==='string'&&x.length<=max&&(!required||!!x.trim())&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(x);
export function scheduleDate(value){
  const m=String(value).trim().match(/^(20\d{2})[-/](\d{2})[-/](\d{2})$/);if(!m)throw new ScheduleError('日付は YYYY/MM/DD で入力してください。');
  const [year,month,day]=m.slice(1).map(Number),date=new Date(Date.UTC(year,month-1,day));if(date.getUTCFullYear()!==year||date.getUTCMonth()+1!==month||date.getUTCDate()!==day)throw new ScheduleError('存在する日付を入力してください。');return `${m[1]}-${m[2]}-${m[3]}`;
}
export function scheduleEventDates(value,endDate){
  const parts=String(value??'').trim().split(/\s*[〜～~]\s*/u);if(parts.length>2||parts.some(part=>!part))throw new ScheduleError('日付は YYYY/MM/DD または YYYY/MM/DD〜YYYY/MM/DD で入力してください。');
  const date=scheduleDate(parts[0]),last=parts.length===2?scheduleDate(parts[1]):endDate===undefined?date:scheduleDate(endDate);
  if(parts.length===2&&endDate!==undefined&&last!==scheduleDate(endDate))throw new ScheduleError('終了日を確認してください。');
  const days=(Date.parse(last+'T00:00:00Z')-Date.parse(date+'T00:00:00Z'))/86400000+1;
  if(days<1||days>31)throw new ScheduleError('終了日は開始日以降、期間は31日以内で入力してください。');
  return {date,...(last===date?{}:{endDate:last})};
}
export const scheduleEventEndDate=event=>event.endDate??event.date;
export const scheduleInputDate=event=>event.endDate&&event.endDate!==event.date?`${event.date}〜${event.endDate}`:event.date;
export function scheduleMonth(value){const m=String(value).trim().match(/^(20\d{2})[-/](0[1-9]|1[0-2])$/);if(!m)throw new ScheduleError('表示月は YYYY/MM で入力してください。');return `${m[1]}-${m[2]}`;}
export const currentScheduleMonth=(now=Date.now())=>new Date(now+9*3600000).toISOString().slice(0,7);
export function shiftScheduleMonth(month,amount){const date=new Date(`${month}-01T00:00:00Z`);date.setUTCMonth(date.getUTCMonth()+amount);return scheduleMonth(date.toISOString().slice(0,7));}
export function scheduleTime(value){
  if(!String(value).trim())return {start:null,end:null};const m=String(value).trim().match(/^([01]\d|2[0-3]):([0-5]\d)(?:\s*[-〜～–]\s*([01]\d|2[0-3]):([0-5]\d))?$/);if(!m)throw new ScheduleError('時刻は HH:MM または HH:MM-HH:MM。空欄は終日です。');
  const start=Number(m[1])*60+Number(m[2]);let end=m[3]===undefined?null:Number(m[3])*60+Number(m[4]);if(end===start)throw new ScheduleError('開始と終了は異なる時刻にしてください。');if(end!==null&&end<start)end+=1440;return {start,end};
}
export function scheduleEvent(input){
  const title=String(input.title??'').normalize('NFKC').trim(),place=String(input.place??'').trim(),description=String(input.description??'').trim();if(!bounded(title,80)||/[\r\n]/.test(title)||!bounded(place,100,false)||/[\r\n]/.test(place)||!bounded(description,500,false))throw new ScheduleError('予定名80文字、場所100文字、説明500文字以内で入力してください。');
  const dates=scheduleEventDates(input.date,input.endDate),time=scheduleTime(input.time??'');if(dates.endDate&&time.start!==null)throw new ScheduleError('複数日の予定は終日です。時刻を空欄にしてください。');
  const color=scheduleColor(input.color);return {title,...dates,...time,place,description,...(color?{color}:{})};
}
export const scheduleEventSignature=e=>JSON.stringify([e.title.normalize('NFKC').trim(),e.date,e.endDate??e.date,e.start,e.end,e.place.trim(),e.description.trim()]);
function importCandidates(inputs){
  if(!Array.isArray(inputs)||inputs.length<1||inputs.length>200)throw new ScheduleError('取り込みは1ファイル1〜200件までです。');
  return inputs.map(scheduleEvent);
}
function uniqueImportEvents(calendar,events){
  const existing=new Set(calendar.events.map(scheduleEventSignature)),seen=new Set(),added=[];let existingDuplicates=0,fileDuplicates=0;
  for(const event of events){const signature=scheduleEventSignature(event);if(existing.has(signature)){existingDuplicates++;continue;}if(seen.has(signature)){fileDuplicates++;continue;}seen.add(signature);added.push(event);}
  return {events:added,eventCount:events.length,duplicates:existingDuplicates+fileDuplicates,existingDuplicates,fileDuplicates};
}
export const planScheduleImport=(calendar,inputs)=>uniqueImportEvents(calendar,importCandidates(inputs));
const validEvent=e=>e&&(e.color===undefined||validScheduleColor(e.color))&&id(e.id)&&Number.isSafeInteger(e.revision)&&e.revision>=0&&bounded(e.title,80)&&!/[\r\n]/.test(e.title)&&scheduleDate(e.date)===e.date&&(!Object.hasOwn(e,'endDate')||typeof e.endDate==='string'&&scheduleDate(e.endDate)===e.endDate&&e.endDate>e.date&&scheduleEventDates(e.date,e.endDate).endDate===e.endDate&&e.start===null&&e.end===null)&&(e.start===null?e.end===null:Number.isInteger(e.start)&&e.start>=0&&e.start<1440&&(e.end===null||Number.isInteger(e.end)&&e.end>e.start&&e.end<e.start+1440))&&bounded(e.place,100,false)&&!/[\r\n]/.test(e.place)&&bounded(e.description,500,false);
function validate(d){
  if(!d||d.version!==1||!Array.isArray(d.calendars)||d.calendars.length>20)throw new ScheduleError('予定表データの形式が不正です。');
  let events=0,pubs=0;const ids=new Set();for(const c of d.calendars){if(!c||!id(c.id)||ids.has(c.id)||!bounded(c.title,60)||/[\r\n]/.test(c.title)||!Number.isSafeInteger(c.revision)||c.revision<0||!Array.isArray(c.events)||c.events.length>200||!c.events.every(validEvent)||new Set(c.events.map(e=>e.id)).size!==c.events.length||!Array.isArray(c.publications)||c.publications.length>10)throw new ScheduleError('予定表データの形式が不正です。');ids.add(c.id);events+=c.events.length;pubs+=c.publications.length;
    for(const p of c.publications){if(!p||!id(p.id)||ids.has(p.id)||!snowflake(p.channelId)||p.guildId!==undefined&&!snowflake(p.guildId)||scheduleMonth(p.month)!==p.month||!['pending','ready'].includes(p.status)||(p.status==='ready'?!snowflake(p.messageId):p.messageId!==null))throw new ScheduleError('予定表の投稿情報が不正です。');ids.add(p.id);}if(new Set(c.publications.map(p=>`${p.channelId}:${p.month}`)).size!==c.publications.length)throw new ScheduleError('予定表の投稿情報が重複しています。');
  }if(!validScheduleHistory(d,validEvent))throw new ScheduleError('予定の変更履歴の形式が不正です。');
  if(events>1000||pubs>50)throw new ScheduleError('予定表の保存件数が上限を超えています。');return d;
}
export class ScheduleStore {
  constructor(path=null){this.path=path;this.data={version:1,calendars:[]};this.tail=Promise.resolve();}
  async load(){if(!this.path)return this;try{if((await stat(this.path)).size>LIMIT)throw new ScheduleError('予定表データが容量上限を超えています。');this.data=validate(JSON.parse(await readFile(this.path,'utf8')));}catch(e){if(e.code!=='ENOENT')throw e;}return this;}
  #findCalendar(id){const c=this.data.calendars.find(c=>c.id===id);if(!c)throw new ScheduleError('予定表が見つかりません。');return c;}
  metadata(id){const calendars=id===undefined?this.data.calendars:[this.#findCalendar(id)];return calendars.map(c=>({id:c.id,title:c.title,revision:c.revision,count:c.events.length,publications:structuredClone(c.publications)}));}
  calendar(id){return structuredClone(this.#findCalendar(id));}
  highlights(id,now){return scheduleHighlights(this.#findCalendar(id).events,now);}
  agendaWindow(id,from,until){return scheduleWindow(this.#findCalendar(id).events,from,until);}
  createSharedMonthCache(){
    // A commit or reload replaces the calendar object, including bulk writes that keep its revision.
    const calendars=new WeakMap();
    return (id,month,build)=>{
      const record=this.#findCalendar(id);
      let months=calendars.get(record);
      if(!months){months=new Map();calendars.set(record,months);}
      if(!months.has(month))months.set(month,build());
      return months.get(month);
    };
  }
  publication(id){for(const c of this.data.calendars){const p=c.publications.find(p=>p.id===id);if(p)return {...structuredClone(p),calendarId:c.id};}throw new ScheduleError('この予定表の投稿は終了しています。');}
  #enqueue(work){const job=this.tail.then(work);this.tail=job.catch(()=>{});return job;}
  async #commit(fn,check=()=>{},calendarId,notify=true){
    await check();
    const affected=new Set();
    if(calendarId!==undefined)affected.add(calendarId);
    const next=structuredClone(this.data),result=fn(next,id=>affected.add(id));
    validate(next);await this.save(next,check);this.data=next;
    // Unscoped bulk writes still request a full refresh.
    try{if(notify)this.changed?.(affected.size?[...affected]:undefined);}catch{}
    return result;
  }
  update(fn,check,calendarId){return this.#enqueue(()=>this.#commit(fn,check,calendarId));}
  async save(data,check=()=>{}){
    if(!this.path){await check();return;}
    const raw=JSON.stringify(data);if(Buffer.byteLength(raw)>LIMIT)throw new ScheduleError('予定表は2MiBまでです。');
    const temp=`${this.path}.${randomUUID()}.tmp`,io=promise=>promise.catch(()=>{throw new ScheduleError('予定表を保存できませんでした。変更は確定していません。');});
    try{
      await io(mkdir(dirname(this.path),{recursive:true,mode:0o700}));
      await io(writeFile(temp,raw,{flag:'wx',mode:0o600}));
      // Permissions and confirmation can change while filesystem operations wait.
      await check();
      await io(rename(temp,this.path));
    }finally{await unlink(temp).catch(()=>{});}
  }
  create(title,check){title=String(title).normalize('NFKC').trim();return this.update((d,markCalendar)=>{const c={id:randomUUID(),title,revision:0,events:[],publications:[]};d.calendars.push(c);markCalendar(c.id);return c.id;},check);}
  rename(id,title,revision,check){title=String(title).normalize('NFKC').trim();return this.update(d=>{const c=d.calendars.find(c=>c.id===id);if(!c||c.revision!==revision)throw new ScheduleError('予定表が変更されました。開き直してください。');c.title=title;c.revision++;},check,id);}
  putEvent(calendarId,eventId,input,revision,check){const event=scheduleEvent(input);return this.update(d=>{const c=d.calendars.find(c=>c.id===calendarId);if(!c)throw new ScheduleError('予定表が見つかりません。');let e=eventId?c.events.find(e=>e.id===eventId):null;if(eventId&&(!e||e.revision!==revision))throw new ScheduleError('予定が変更されました。開き直して編集してください。');const before=e?eventSnapshot(e):null;if(!e){e={id:randomUUID(),revision:0};c.events.push(e);}else e.revision++;delete e.endDate;Object.assign(e,event);c.revision++;if(before)recordScheduleChange(d,c,'edit',[before],[e]);return e.id;},check,calendarId);}
  putEvents(calendarId,inputs,calendarRevision,check){
    if(!Array.isArray(inputs)||inputs.length<1||inputs.length>26)throw new ScheduleError('一括登録は1〜26件で指定してください。');
    const events=inputs.map(scheduleEvent);
    return this.update(d=>{const c=d.calendars.find(c=>c.id===calendarId);if(!c||c.revision!==calendarRevision)throw new ScheduleError('予定表が変更されました。内容を確認し直してください。');if(c.events.length+events.length>200||d.calendars.reduce((n,c)=>n+c.events.length,0)+events.length>1000)throw new ScheduleError('予定の保存件数が上限を超えています。');const added=events.map(event=>({id:randomUUID(),revision:0,...event}));c.events.push(...added);c.revision++;return added.map(event=>event.id);},check,calendarId);
  }
  importEvents(calendarId,inputs,calendarRevision,check){
    const events=importCandidates(inputs);
    return this.update(d=>{
      const c=d.calendars.find(c=>c.id===calendarId);if(!c||c.revision!==calendarRevision)throw new ScheduleError('予定表が変更されました。ファイルを選び直して内容を確認してください。');
      const plan=uniqueImportEvents(c,events);if(!plan.events.length)throw new ScheduleError('新しく取り込む予定はありません。同じ内容は登録済みです。');
      if(c.events.length+plan.events.length>200||d.calendars.reduce((n,c)=>n+c.events.length,0)+plan.events.length>1000)throw new ScheduleError('予定の保存件数が上限を超えています。');
      const added=plan.events.map(event=>({id:randomUUID(),revision:0,...event}));c.events.push(...added);c.revision++;
      return {ids:added.map(e=>e.id),added:added.length,duplicates:plan.duplicates};
    },check,calendarId);
  }
  setEventColor(calendarId,eventId,color,revision,check){
    color=scheduleColor(color);return this.update(d=>{const c=d.calendars.find(c=>c.id===calendarId),e=c?.events.find(e=>e.id===eventId);if(!e||e.revision!==revision)throw new ScheduleError('予定が変更されました。詳細を開き直してください。');const before=eventSnapshot(e);if(color)e.color=color;else delete e.color;e.revision++;c.revision++;recordScheduleChange(d,c,'color',[before],[e]);},check,calendarId);
  }
  removeEvent(calendarId,eventId,revision,check){return this.update(d=>{const c=d.calendars.find(c=>c.id===calendarId),e=c?.events.find(e=>e.id===eventId);if(!e||e.revision!==revision)throw new ScheduleError('予定が変更されました。開き直してください。');c.events=c.events.filter(e=>e.id!==eventId);c.revision++;recordScheduleChange(d,c,'delete',[e],[]);},check,calendarId);}
  shiftEvents(calendarId,eventIds,days,revision,check){
    const ids=Array.isArray(eventIds)?[...eventIds]:eventIds;
    return this.update(d=>{const c=d.calendars.find(c=>c.id===calendarId);if(!c||c.revision!==revision)throw new ScheduleError('予定表が変更されました。移動のプレビューを確認し直してください。');const plan=scheduleShift(c,ids,days);for(const {after} of plan.changes)Object.assign(c.events.find(e=>e.id===after.id),after,{revision:after.revision+1});c.revision++;recordScheduleChange(d,c,'shift',plan.changes.map(v=>v.before),plan.changes.map(v=>c.events.find(e=>e.id===v.after.id)));return plan.changes.map(v=>v.after.id);},check,calendarId);
  }
  restoreHistory(calendarId,historyId,revision,check){
    return this.update(d=>{const c=d.calendars.find(c=>c.id===calendarId);if(!c||c.revision!==revision)throw new ScheduleError('予定表が変更されました。復元の確認を開き直してください。');const plan=scheduleRestoration(c,historyId),before=plan.entry.before;for(const e of plan.events){const index=c.events.findIndex(v=>v.id===e.id);if(index<0)c.events.push(e);else c.events[index]=e;}plan.entry.restored=true;c.revision++;recordScheduleChange(d,c,'restore',before,plan.events);return plan.events.map(e=>e.id);},check,calendarId);
  }
  clearHistory(calendarId,revision,historyKey,check){
    return this.update(d=>{const c=d.calendars.find(c=>c.id===calendarId);if(!c||c.revision!==revision||historyFingerprint(c)!==historyKey)throw new ScheduleError('履歴が変更されました。消去の確認を開き直してください。');delete c.history;c.revision++;},check,calendarId);
  }
  reserve(calendarId,channelId,month,check,guildId){month=scheduleMonth(month);return this.update(d=>{const c=d.calendars.find(c=>c.id===calendarId);if(!c)throw new ScheduleError('予定表が見つかりません。');if(c.publications.filter(p=>p.guildId===guildId).length>=5)throw new ScheduleError('このサーバーの共有投稿は予定表ごとに5件までです。');if(c.publications.some(p=>p.channelId===channelId&&p.month===month))throw new ScheduleError('このチャンネル・表示月は投稿済み、または送信結果の確認待ちです。「投稿を更新」か「投稿URLで復旧」を使ってください。');const p={id:randomUUID(),channelId,month,status:'pending',messageId:null,...(guildId?{guildId}:{})};c.publications.push(p);return p.id;},check,calendarId);}
  complete(id,messageId,check){return this.update((d,markCalendar)=>{const c=d.calendars.find(c=>c.publications.some(p=>p.id===id)),p=c?.publications.find(p=>p.id===id);if(!p||p.status!=='pending')throw new ScheduleError('この投稿は確認済みです。');p.messageId=messageId;p.status='ready';markCalendar(c.id);},check);}
  changeMonth(id,month,revision,check){month=scheduleMonth(month);return this.update((d,markCalendar)=>{const c=d.calendars.find(c=>c.publications.some(p=>p.id===id)),p=c?.publications.find(p=>p.id===id);if(!p||p.status!=='ready'||JSON.stringify({...p,calendarId:c.id})!==revision)throw new ScheduleError('投稿情報が変更されました。開き直してください。');if(c.publications.some(x=>x.id!==id&&x.channelId===p.channelId&&x.month===month))throw new ScheduleError('このチャンネルの表示月はすでに登録されています。');p.month=month;markCalendar(c.id);},check);}
  cancelPending(id,revision,check){return this.update((d,markCalendar)=>{const c=d.calendars.find(c=>c.publications.some(p=>p.id===id)),p=c?.publications.find(p=>p.id===id);if(!p||p.status!=='pending'||JSON.stringify({...p,calendarId:c.id})!==revision)throw new ScheduleError('投稿の状態が変わりました。開き直してください。');c.publications=c.publications.filter(p=>p.id!==id);markCalendar(c.id);},check);}
  // Shared posts showing a past month move to the current month; future months stay until they arrive.
  // A post whose channel already shows the current month is left as is instead of failing the whole update.
  followMonth(month,check,{notify=true}={}){
    try{month=scheduleMonth(month);}catch(error){return Promise.reject(error);}
    const canMove=(p,publications)=>p.status==='ready'&&p.month<month&&!publications.some(other=>other.channelId===p.channelId&&other.month===month);
    return this.#enqueue(()=>{
      if(!this.data.calendars.some(c=>c.publications.some(p=>canMove(p,c.publications))))return [];
      return this.#commit((d,markCalendar)=>{
        const moved=[];
        for(const c of d.calendars)for(const p of c.publications)if(canMove(p,c.publications)){p.month=month;moved.push(p.id);markCalendar(c.id);}
        return moved;
      },check,undefined,notify);
    });
  }
  unpublish(id,revision,check){return this.update((d,markCalendar)=>{const c=d.calendars.find(c=>c.publications.some(p=>p.id===id)),p=c?.publications.find(p=>p.id===id);if(!p||p.status!=='ready'||JSON.stringify({...p,calendarId:c.id})!==revision)throw new ScheduleError('共有の状態が変わりました。開き直してください。');c.publications=c.publications.filter(p=>p.id!==id);markCalendar(c.id);},check);}

}
