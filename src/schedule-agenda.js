// Calendar dates are Japanese dates. All-day end dates are inclusive, timed ends exclusive.
const minute=60000,day=86400000;
const midnight=date=>Date.parse(`${date}T00:00:00+09:00`);
const shortDate=date=>`${Number(date.slice(5,7))}/${Number(date.slice(8))}`;
const clock=value=>`${String(Math.floor(value%1440/60)).padStart(2,'0')}:${String(value%60).padStart(2,'0')}`;

function scheduleTiming(event,now){
  const start=midnight(event.date)+(event.start??0)*minute;
  // With no specified end, show the event through its starting minute only.
  const end=event.start===null?midnight(event.endDate??event.date)+day:
    event.end===null?start+minute:midnight(event.date)+event.end*minute;
  if(end<=now)return null;
  const active=start<=now;
  return {start,end,active};
}

export function compareAgenda(a,b){
  return Number(b.active)-Number(a.active)||(a.active?a.end-b.end:a.start-b.start)||a.start-b.start||a.title.localeCompare(b.title,'ja')||a.id.localeCompare(b.id);
}

// Copy just the visible titles and timing, never histories, locations or notes.
export function scheduleHighlights(events,now){
  const choices=[];
  const today=new Date(now+9*3600000).toISOString().slice(0,10);
  for(const event of events){
    const timing=scheduleTiming(event,now);
    if(!timing)continue;
    choices.push({event,id:event.id,title:event.title,...timing});
  }
  return choices.sort(compareAgenda).slice(0,3).map(({event,...timing})=>{
    const {revision,date,start,end,endDate}=event;
    const when=date===today?'今日':date.slice(0,4)===today.slice(0,4)?shortDate(date):`${date.slice(0,4)}/${shortDate(date)}`;
    let label=`${when} ${start===null?'終日':clock(start)}`;
    if(timing.active){
      if(start===null)label=endDate?`開催中 · ${shortDate(endDate)}まで`:'今日 · 終日';
      else label=end===null?'開始時刻です':`開催中 · ${end>=1440&&date===today?'翌日 ':''}${clock(end)}まで`;
    }
    return {revision,label,...timing};
  });
}

// A separate projection for the private channel view. Do not clone notes,
// history, attendee data or other channels' publications just to list dates.
export function scheduleWindow(events,from,until){
  const result=[];
  for(const event of events){
    const timing=scheduleTiming(event,from);
    if(timing&&timing.start<until){
      const {id,revision,title,date,start,end,endDate}=event;
      result.push({id,revision,title,date,start,end,...(endDate?{endDate}:{}),from:timing.start,until:timing.end});
    }
  }
  return result;
}

export const agendaPeriods={
  week:{label:'今日から7日間',days:7},
  today:{label:'今日の予定',days:1},
  tomorrow:{label:'明日の予定',days:1,offset:1},
  month:{label:'今日から30日間',days:30},
  overlap:{label:'時刻の重なり · 30日間',days:30},
};
const jpDay=stamp=>new Date(stamp+9*3600000).toISOString().slice(0,10);
export function agendaRange(period,now){
  const today=midnight(jpDay(now)),named=Object.hasOwn(agendaPeriods,period)?agendaPeriods[period]:null;
  // Date options carry the exact day the member chose, even across midnight.
  const first=named?today+day*(named.offset??0):midnight(period);
  if(!named&&(!Number.isFinite(first)||jpDay(first)!==period||first<today||first>=today+7*day))throw new RangeError('日付を確認してください。');
  const label=named?.label??`${shortDate(period)}（${dayName(period)}）の予定`;
  return {label,period,first,from:Math.max(first,now),until:first+(named?.days??1)*day,today:jpDay(today),tomorrow:jpDay(today+day)};
}

// Mark timed overlaps once in chronological order. Minutes are discrete,
// so a missing end stays visible throughout its start minute only. Event
// pairs ending at another start or before the chosen window never collide.
function markOverlaps(events,from){
  let longest=null,count=0;
  for(const event of events){
    if(event.start===null)continue;
    if(longest&&longest.until>Math.max(event.from,from)){
      if(!longest.overlap){longest.overlap=true;count++;}
      event.overlap=true;count++;
    }
    if(!longest||longest.until<event.until)longest=event;
  }
  return count;
}
export function channelAgenda(publications,store,period,now){
  const range=agendaRange(period,now);
  const entries=publications.flatMap(({id,title,calendarId})=>store.agendaWindow(calendarId,range.from,range.until)
    .map(event=>({...event,publicationId:id,calendar:title,active:event.from<=now})));
  entries.sort((a,b)=>a.from-b.from||a.until-b.until||a.title.localeCompare(b.title,'ja')||a.id.localeCompare(b.id));
  const conflicts=markOverlaps(entries,range.from);
  return {range,conflicts,events:period==='overlap'?entries.filter(event=>event.overlap):entries};
}

const weekday='日月火水木金土';
const dayName=date=>weekday[new Date(midnight(date)+9*3600000).getUTCDay()];
export function agendaWeek({range,events}){
  if(range.period!=='week')return [];
  const days=Array.from({length:7},(_,index)=>{
    const date=jpDay(range.first+index*day);
    return {date,weekday:dayName(date),label:shortDate(date),count:0};
  });
  for(const event of events){
    const first=Math.max(0,Math.floor((event.from-range.first)/day));
    const last=Math.min(days.length,Math.ceil((event.until-range.first)/day));
    for(let d=first;d<last;d++)days[d].count++;
  }
  return days;
}
export function agendaLabel(event,range){
  const name=date=>`${date.slice(0,4)!==range.today.slice(0,4)?date.slice(0,4)+'/':''}${shortDate(date)}(${dayName(date)})`;
  const prefix=event.date===range.today?'今日':event.date===range.tomorrow?'明日':name(event.date);
  if(event.start===null)return `${prefix}${event.endDate?'〜'+name(event.endDate):''} 終日`;
  return `${prefix} ${clock(event.start)}${event.end===null?'':`〜${event.end>=1440?'翌':''}${clock(event.end)}`}`;
}
