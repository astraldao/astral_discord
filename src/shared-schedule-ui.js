import {ActionRowBuilder,AttachmentBuilder,ButtonBuilder,ButtonStyle,StringSelectMenuBuilder,escapeMarkdown,MessageFlags,ChannelType,PermissionFlagsBits as P} from 'discord.js';
import {GameSessions} from './game-sessions.js';
import {themed,menuHomeButton} from './ui.js';
import {compareAgenda,agendaPeriods,agendaLabel,agendaWeek,channelAgenda} from './schedule-agenda.js';
import {agendaWeekImage} from './calendar-image.js';
import {optionText} from './compact-controls.js';
import {ScheduleError} from './schedule-errors.js';
const {payload}=themed('schedule');

const text=value=>escapeMarkdown(value).replace(/@/g,'＠');
const failure=message=>new ScheduleError(message);
const row=(...items)=>new ActionRowBuilder().addComponents(...items);
const button=(s,action,label)=>new ButtonBuilder().setCustomId(`calendars:${s.id}:${s.turn}:${action}`).setLabel(label).setStyle(ButtonStyle.Secondary);
const periods=Object.keys(agendaPeriods);
const rangeDate=stamp=>{
  const date=new Date(stamp+9*3600000).toISOString();
  return `${Number(date.slice(5,7))}/${Number(date.slice(8,10))}`;
};
const agendaPageSize=5;
export function channelAgendaScreen(s,agenda,showWeek=true){
  const {range,events,conflicts}=agenda,pages=Math.max(1,Math.ceil(events.length/agendaPageSize));
  s.agendaPage=Math.min(pages-1,Math.max(0,s.agendaPage));
  const start=s.agendaPage*agendaPageSize,visible=events.slice(start,start+agendaPageSize);
  s.agenda=visible.map(({publicationId,id,revision})=>({publicationId,id,revision}));
  const control=action=>`calendars:${s.id}:${s.turn}:${action}`;
  const span=rangeDate(range.first)+(range.until-range.first>86400000?`〜${rangeDate(range.until-1)}`:'');
  const week=agendaWeek(agenda),days=week.slice(2).filter(d=>d.count);
  s.dates=days.map(d=>d.date);
  const choices=periods.map(value=>({value,label:agendaPeriods[value].label,default:range.period===value}));
  for(const d of days)choices.push({value:d.date,label:`${d.label}（${d.weekday}）· ${d.count}件`,description:'この日の予定だけを見る'});
  if(!periods.includes(range.period))choices.push({value:range.period,label:range.label,default:true});
  const lines=[`**${span}** · 日本時間 · ${events.length}件${pages>1?` · ${s.agendaPage+1}/${pages}ページ`:''}`];
  if(s.incomplete)lines.push('確認できた共有投稿のみ表示中です。「更新」で再確認できます。');
  if(conflicts)lines.push(`時刻の重なり ${conflicts}件（終日を除く）`);
  else if(!visible.length)lines.push('',s.incomplete?'この範囲で確認できた予定はありません。':range.period==='overlap'?'この先30日間に時刻が重なる予定はありません。':'この期間に開催中・これからの予定はありません。');
  const options=visible.map((event,index)=>{
    const when=agendaLabel(event,range),mark=[event.active?'開催中':'',event.overlap?'重なり':''].filter(Boolean).join('・');
    lines.push('',`**${when}**${mark?' · '+mark:''}`,`${text(event.title)}　·　${text(event.calendar)}`);
    return {label:event.title,description:optionText(`${when} · ${event.calendar}`),value:String(index)};
  });
  const controls=[
    row(new StringSelectMenuBuilder().setCustomId(control('period')).setPlaceholder('期間・日付を選ぶ').addOptions(choices)),
    ...(options.length?[row(new StringSelectMenuBuilder().setCustomId(control('agenda')).setPlaceholder('予定の詳細を開く').addOptions(options))]:[]),
    ...(pages>1?[row(button(s,'earlier','前へ').setDisabled(!start),button(s,'later','次へ').setDisabled(s.agendaPage===pages-1))]:[]),
    row(button(s,'directory','予定表を選ぶ'),button(s,'reload','更新'),menuHomeButton()),
  ];
  const message={...payload(`このチャンネル · ${range.label}`,lines.join('\n'),{components:controls}),attachments:[]};
  if(showWeek&&range.period==='week'&&visible.length){
    const {buffer,alt}=agendaWeekImage(week);
    message.files=[new AttachmentBuilder(buffer,{name:'agenda-week.png',description:alt})];
    message.embeds[0].setImage('attachment://agenda-week.png');
  }
  return message;
}

export async function sharedScheduleAccess(guild,i){
  let member,channel,bot;
  try{[member,channel,bot]=await Promise.all([guild.members.fetch({user:i.user.id,force:true}),guild.channels.fetch(i.channelId,{force:true}),guild.members.fetchMe({force:true})]);}
  catch{throw failure('このチャンネルの権限を確認できませんでした。少し待ってからメニューを開き直してください。');}
  if(channel?.type!==ChannelType.GuildText||(channel.guildId??channel.guild?.id)!==guild.id)throw failure('予定表が共有されているテキストチャンネルで開いてください。');
  if(!channel.permissionsFor(member)?.has([P.ViewChannel,P.ReadMessageHistory]))throw failure('このチャンネルの閲覧・メッセージ履歴の権限を確認してください。');
  if(!channel.permissionsFor(bot)?.has([P.ViewChannel,P.ReadMessageHistory]))throw failure('Botにこのチャンネルの閲覧・メッセージ履歴の権限が必要です。');
  return {channel,bot};
}
export async function sharedScheduleMessage(channel,bot,publication){
  let message;try{message=await channel.messages.fetch({message:publication.messageId,force:true,cache:false});}
  catch{throw failure('元の共有投稿を確認できませんでした。管理者に投稿の復旧を依頼してください。');}
  if(message.author?.id!==bot.id||message.id!==publication.messageId||message.channelId&&message.channelId!==channel.id||!message.components?.some(r=>r.components.some(b=>b.customId===`schedule:panel:${publication.id}`)))throw failure('元の予定表の投稿を確認できませんでした。管理者に投稿の復旧を依頼してください。');
  return message;
}

// List only verified publications in the invoking channel, never server-wide data.
export function createSharedScheduleController({guild,store,openCalendar,now=()=>Date.now(),access=i=>sharedScheduleAccess(guild,i)}={}){
  const sessions=new GameSessions(now),scans=new Map();
  const get=(id,i)=>{const s=sessions.get(id,i.user.id);if(s.channelId!==i.channelId)throw failure('元のチャンネルから操作してください。');return s;};
  const current=s=>{
    if(!s.publications.length)return [];
    const available=new Map();
    for(const c of store.metadata())for(const p of c.publications){
      if(p.status==='ready'&&p.channelId===s.channelId)available.set(p.id,{...p,calendarId:c.id,title:c.title,count:c.count,revision:c.revision});
    }
    return s.publications.flatMap(verified=>{
      const p=available.get(verified.id);
      if(p&&p.messageId===verified.messageId&&p.calendarId===verified.calendarId&&p.revision===verified.revision)return [p];
      s.incomplete=true;return [];
    });
  };
  function screen(s,fresh=true){
    const all=current(s),count=Math.max(1,Math.ceil(all.length/10));s.page=Math.max(0,Math.min(count-1,s.page));const items=all.slice(s.page*10,(s.page+1)*10);
    const time=now();
    // Paging must not expose new events until the source posts have been verified again.
    const sources=fresh?all:all.filter(p=>s.agenda.some(a=>a.publicationId===p.id));
    const highlights=sources.flatMap(p=>store.highlights(p.calendarId,time)
      .filter(e=>fresh||s.agenda.some(a=>a.publicationId===p.id&&a.id===e.id&&a.revision===e.revision))
      .map(event=>({...event,publication:p}))).sort(compareAgenda).slice(0,3);
    s.agenda=highlights.map(({publication,id,revision})=>({publicationId:publication.id,id,revision}));
    const summary=highlights.map(event=>`**${event.label}** · ${text(event.title)}\n${text(event.publication.title)}${event.active?'':` · <t:${Math.floor(event.start/1000)}:R>`}`).join('\n\n');
    const body=all.length?`${summary?`${summary}\n\n`:''}共有予定表 **${all.length}件** · 日本時間${count>1?` · ${s.page+1}/${count}ページ`:''}`:'確認できる共有予定表がありません。管理者が /admin → 予定表 → 予定表を選択 → 共有・投稿 から、このチャンネルに共有してください。';
    const notice=s.incomplete?'\n一部の共有投稿を確認できません。再確認してください。':'';
    return {...payload('📅  このチャンネルの予定表',body+notice,{components:[
      ...(items.length?[row(new StringSelectMenuBuilder().setCustomId(`calendars:${s.id}:${s.turn}:select`).setPlaceholder('共有予定表を選ぶ').addOptions(...items.map(p=>({label:p.title,value:p.id,description:`予定 ${p.count}件 · ${p.month}の共有投稿`}))))]:[]),
      ...(highlights.length?[row(new StringSelectMenuBuilder().setCustomId(`calendars:${s.id}:${s.turn}:agenda`).setPlaceholder('直近の予定を開く').addOptions(highlights.map((event,index)=>({label:event.title,value:String(index),description:`${event.label} · ${event.publication.title}`}))))]:[]),
      ...(count>1?[row(button(s,'prev','前へ').setDisabled(s.page===0),button(s,'next','次へ').setDisabled(s.page===count-1))]:[]),
      row(...(all.length?[button(s,'combined','まとめて見る').setStyle(ButtonStyle.Primary)]:[]),button(s,'refresh',all.length?'再確認':'共有投稿を確認'),menuHomeButton()),
    ]}),attachments:[]};
  }
  async function ack(i){if(i.deferred||i.replied)return;if(i.message?.flags?.has(MessageFlags.Ephemeral))await i.deferUpdate();else await i.deferReply({flags:MessageFlags.Ephemeral});}
  async function error(i,error){
    const m={...payload('📅  共有予定表',error instanceof ScheduleError?error.message:'予定表を開けませんでした。閲覧権限を確認してメニューから開き直してください。',{state:'warning',components:[row(menuHomeButton())]}),attachments:[]};
    if(i.deferred||i.replied)await i.editReply(m);else await i.reply({...m,flags:MessageFlags.Ephemeral});
  }
  function scan(channel,bot){
    if(scans.has(channel.id))return scans.get(channel.id);
    if(scans.size>=4)throw failure('共有投稿を確認中です。少し待ってから開き直してください。');
    const job=Promise.resolve().then(async()=>{
      const calendars=store.metadata().map(c=>c.publications.filter(p=>p.channelId===channel.id&&p.status==='ready').map(p=>({...p,calendarId:c.id,revision:c.revision}))).filter(items=>items.length),found=[];
      for(let at=0;at<calendars.length;at+=3){
        const batch=await Promise.all(calendars.slice(at,at+3).map(async publications=>{
          for(const p of publications){try{await sharedScheduleMessage(channel,bot,p);return {id:p.id,calendarId:p.calendarId,messageId:p.messageId,revision:p.revision};}catch{}}
          return null;
        }));found.push(...batch.filter(Boolean));
      }
      return {publications:found,incomplete:found.length!==calendars.length};
    });
    scans.set(channel.id,job);void job.finally(()=>{if(scans.get(channel.id)===job)scans.delete(channel.id);}).catch(()=>{});return job;
  }
  return {sessions,async open(i){try{
    await ack(i);const {channel,bot}=await access(i);
    const s=sessions.create(i.user.id);Object.assign(s,{channelId:i.channelId,turn:0,page:0,publications:[],busy:true});
    try{Object.assign(s,await scan(channel,bot));await access(i);get(s.id,i);await i.editReply(screen(s));}finally{s.busy=false;}
  }catch(e){await error(i,e);}},async handle(i){let s,locked=false;try{
    await ack(i);const [,id,turn,action]=i.customId.split(':');s=get(id,i);if(s.busy)throw failure('共有投稿を確認中です。少し待ってから操作してください。');s.busy=true;locked=true;
    const {channel,bot}=await access(i);get(id,i);if(String(s.turn)!==turn)throw failure('古い画面です。メニューの「予定表」から開き直してください。');
    const list=s.period!==undefined;
    if(action==='select'||action==='agenda'){
      const value=i.values?.[0],event=action==='agenda'&&typeof value==='string'&&/^[0-4]$/u.test(value)?s.agenda?.[Number(value)]:null;
      const selected=action==='agenda'?event?.publicationId:value;
      if(i.values?.length!==1||list&&action==='select'||!current(s).some(p=>p.id===selected))throw failure('共有予定表を選び直してください。');
      s.turn++;
      const highlight=event&&list?{...event,back:`calendars:${s.id}:${s.turn}:reload`}:event;
      await openCalendar(i,selected,highlight);return;
    }
    if(action==='period'){
      if(!list||i.values?.length!==1||typeof i.values[0]!=='string'||!(Object.hasOwn(agendaPeriods,i.values[0])||s.dates?.includes(i.values[0])||i.values[0]===s.period))throw failure('表示する期間を選び直してください。');
      s.period=i.values[0];s.agendaPage=0;
    }else if(action==='combined'&&!list){s.period='week';s.agendaPage=0;}
    else if(action==='directory'&&list){delete s.period;delete s.agendaPage;}
    else if((action==='earlier'||action==='later')&&list)s.agendaPage+=action==='earlier'?-1:1;
    else if((action==='prev'||action==='next')&&!list)s.page+=action==='prev'?-1:1;
    else if(action!==(list?'reload':'refresh'))throw failure('予定表の一覧から操作してください。');
    // A new date range or page may introduce events from any source. Never
    // show them based on a previous scan or a stale revision in the session.
    const fresh=action!=='prev'&&action!=='next';
    if(fresh)Object.assign(s,await scan(channel,bot));
    await access(i);get(id,i);s.turn++;
    const m=s.period?channelAgendaScreen(s,channelAgenda(current(s),store,s.period,now()),i.appPermissions?.has(P.AttachFiles)!==false):screen(s,fresh);
    await i.editReply(m);
  }catch(e){await error(i,e);}finally{if(locked)s.busy=false;}}};
}
