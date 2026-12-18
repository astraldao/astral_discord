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
