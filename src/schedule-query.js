import {scheduleRange,scheduleWeek,scheduleWeekend,offsetScheduleDate} from './schedule-range.js';
import {scheduleDate,scheduleMonth,shiftScheduleMonth} from './schedule-store.js';
import {ScheduleError} from './schedule-errors.js';
const normalize=value=>String(value??'').normalize('NFKC').toLocaleLowerCase('ja-JP').replace(/\s+/gu,' ').trim();

function resolveTerm(term,today){
  if(term==='日付:今日')return `日付:${today}`;
  if(term==='日付:明日'||term==='日付:明後日')return `日付:${offsetScheduleDate(today,term==='日付:明日'?1:2)}`;
  if(term==='月:今月'||term==='月:来月')return `月:${shiftScheduleMonth(today.slice(0,7),term==='月:今月'?0:1)}`;
  if(term==='期間:今週'||term==='期間:来週'||term==='期間:今週末'){
    const range=term==='期間:今週末'?scheduleWeekend(today):scheduleWeek(term==='期間:来週'?offsetScheduleDate(scheduleWeek(today).rangeEnd,1):today);
    return `期間:${range.rangeStart}〜${range.rangeEnd}`;
  }
  return term;
}

export function scheduleQuery(value,today){
  let query=normalize(value);
  if(query.length>80||/[\p{Cc}\p{Cf}]/u.test(query))throw new ScheduleError('検索語は80文字以内で入力してください。');
  if(today){
    query=query.split(' ').map(term=>resolveTerm(term,today)).join(' ');
    if(query.length>80)throw new ScheduleError('日付を展開すると80文字を超えます。検索語を短くしてください。');
  }
  for(const term of query.split(' '))searchDate(term);
  return query;
}

// Explicit prefixes keep ordinary titles (including bare dates) searchable as text.
function searchDate(term){
  if(term.startsWith('日付:')){const date=scheduleDate(term.slice(3));return {start:date,end:date};}
  if(term.startsWith('期間:')){
    const parts=term.slice(3).split(/[〜~]/u);
    if(parts.length!==2||parts.some(part=>!part))throw new ScheduleError('期間は 期間:YYYY/MM/DD〜YYYY/MM/DD で入力してください。');
    const {rangeStart,rangeEnd}=scheduleRange(...parts);
    return {start:rangeStart,end:rangeEnd};
  }
  if(term.startsWith('月:')){
    const month=scheduleMonth(term.slice(2)),[year,m]=month.split('-').map(Number);
    return {start:`${month}-01`,end:`${month}-${new Date(Date.UTC(year,m,0)).getUTCDate()}`};
  }
  return null;
}
const lastDate=event=>event.endDate??(event.end>1440?new Date(Date.parse(`${event.date}T00:00:00Z`)+86400000).toISOString().slice(0,10):event.date);

// Search stays inside one authorized calendar. Spaces combine terms with AND.
export function selectedScheduleEvents(calendar,{month,date,query,rangeStart,rangeEnd}={}){
  const terms=query?scheduleQuery(query).split(' ').filter(Boolean):[];
  const words=[],dates=[];
  for(const term of terms){
    const dateRange=searchDate(term);
    if(dateRange)dates.push(dateRange);
    else words.push(term);
  }
  const range=!terms.length&&(rangeStart!==undefined||rangeEnd!==undefined)?scheduleRange(rangeStart,rangeEnd):null;
  return calendar.events.filter(event=>{
    if(terms.length){
      if(dates.some(filter=>event.date>filter.end||lastDate(event)<filter.start))return false;
      if(!words.length)return true;
      const text=normalize([event.title,event.place,event.description].join(' '));
      return words.every(term=>text.includes(term));
    }
    if(range){
      // A midnight end belongs only to the previous date; a later end overlaps the next date.
      const last=lastDate(event);
      return event.date<=range.rangeEnd&&last>=range.rangeStart;
    }
    const end=event.endDate??event.date;
    return (!month||event.date.slice(0,7)<=month&&end.slice(0,7)>=month)&&(!date||event.date<=date&&end>=date);
  }).sort((a,b)=>a.date.localeCompare(b.date)||(a.start??-1)-(b.start??-1)||a.title.localeCompare(b.title)||a.id.localeCompare(b.id));
}
