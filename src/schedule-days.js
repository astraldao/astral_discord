import {scheduleMonth} from './schedule-store.js';
import {selectedScheduleEvents} from './schedule-query.js';
import {calendarLayout} from './calendar-image.js';
export function scheduleImageOverflow(session,calendar){
  if(session.view!=='list'||session.query||session.date||session.display==='list'||['week','upcoming'].includes(session.period))return [];
  return calendarLayout(session.month,calendar.events).cells.filter(day=>day.hidden>0).map(day=>({date:day.date,hidden:day.hidden}));
}
export function scheduleDays(calendar,month,today,{onlyEvents=false,onlyHidden=false}={}){
  month=scheduleMonth(month);const [year,m]=month.split('-').map(Number),count=new Date(Date.UTC(year,m,0)).getUTCDate();
  const hidden=onlyHidden?new Map(calendarLayout(month,calendar.events).cells.filter(day=>day.hidden>0).map(day=>[day.date,day.hidden])):null;
  // Preserve the month list's ordering for previews, including carry-in all-day events.
  const daily=Array.from({length:count},()=>({count:0,preview:[]}));
  for(const event of selectedScheduleEvents(calendar,{month})){
    const end=event.endDate??event.date;
    const first=event.date.startsWith(month)?Number(event.date.slice(8)):1;
    const last=end.startsWith(month)?Number(end.slice(8)):count;
    for(let day=first;day<=last;day++){
      const entry=daily[day-1];
      entry.count++;
      if(entry.count<=2)entry.preview.push(event.title);
    }
  }
  return Array.from({length:count},(_,n)=>{
    const date=`${month}-${String(n+1).padStart(2,'0')}`,events=daily[n];
    const weekday=['日','月','火','水','木','金','土'][new Date(`${date}T00:00:00Z`).getUTCDay()];
    const preview=events.preview.join(' / '),description=`予定 ${events.count}件${hidden?.has(date)?` · 画像では+${hidden.get(date)}件`:''}${preview?` · ${preview}`:''}`;
    let short='';for(const char of description){if(short.length+char.length>97)break;short+=char;}
    return {date,count:events.count,label:`${m}/${n+1}（${weekday}）${date===today?' · 今日':''} · ${events.count}件`,description:description.length<=100?description:short+'…'};
  }).filter(day=>(!onlyEvents||day.count)&&(!onlyHidden||hidden.has(day.date)));
}
