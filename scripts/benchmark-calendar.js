// Deterministic synthetic data. No stored events, Discord traffic or filesystem writes.
import {calendarImage} from '../src/calendar-image.js';
import {createHash} from 'node:crypto';
const days=31,today='2026-10-14',title='あすとらるの定例会';
const events=Array.from({length:200},(_,n)=>{const index=(n*13+3)%days+1,start=(n*145)%1440;
   return {id:String(n),title:['日本語の予定','定例会','卓の打ち合わせ','TRPG卓　月の庭へ','説明会と配信','お祝い＊３','招待する','お知らせ','よく遊ぶ１','12月定例'][n%10]+n,
      start:n%4?start:null,date:'2026-10-'+String(index).padStart(2,'0'),...(!((n%4)||index>28)?{endDate:'2026-11-01'}:{})};});
const run=i=>calendarImage('2026-10',events.slice(0,i),{today,selectedDate:i%2?today:undefined,title});
const hash=createHash('sha256');
for (let i=0;i<=200;i+=2)hash.update(run(i).buffer);
console.log(hash.digest('hex'));
for(const n of [0,24,200]){
 const ms=[];let img;
 for(let i=0;i<50;i++){
  const begin=performance.now();img=run(n);ms.push(performance.now()-begin);
 }
 ms.sort((a,b)=>a-b);
 console.log(JSON.stringify({n,median:+((ms[24]+ms[25])/2).toFixed(2),p95:+ms[47].toFixed(2),bytes:img.buffer.length,height:img.height}));
}
