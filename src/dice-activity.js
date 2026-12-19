// Only bounded, aggregate counters. No message, member or channel identity enters the window.
const keys=['local','guide','candidates','assisted','throttled','changed','unknown'];
const fresh=()=>Object.fromEntries(keys.map(key=>[key,0]));
const maximum=999999;
export function safeDiceActivity(value){
  if(!value||typeof value!=='object'||Array.isArray(value))return null;
  const result=fresh();
  for(const key of keys)if(Number.isSafeInteger(value[key])&&value[key]>=0&&value[key]<=maximum)result[key]=value[key];
  return result;
}
export function createDiceActivity(now){
  const buckets=Array(15);
  const minute=()=>Math.floor(now()/60000);
  return {record(key){
    const at=minute(),index=at%buckets.length;
    let row=buckets[index];
    if(row?.at!==at)row=buckets[index]={at,counts:fresh()};
    if(Object.hasOwn(row.counts,key))row.counts[key]=Math.min(maximum,row.counts[key]+1);
  },snapshot(){
    const at=minute(),totals=fresh();
    for(const row of buckets)if(row&&row.at<=at&&row.at>at-buckets.length){
      for(const key of keys)totals[key]=Math.min(maximum,totals[key]+row.counts[key]);
    }
    return totals;
  }};
}
export function diceActivitySummary(raw){
  const d=safeDiceActivity(raw);if(!d)return '';
  const lines=['**このサーバー · 直近約15分**',
    `Bot内で抽選 ${d.local}件 · 入力案内 ${d.guide}件`,
    `Jev判定対象 ${d.candidates}件 · 返信 ${d.assisted}件（再利用含む）`];
  const exceptions=[d.throttled&&`混雑・連投 ${d.throttled}件`,d.changed&&`確認中止 ${d.changed}件`,d.unknown&&`送信結果不明 ${d.unknown}件`].filter(Boolean);
  if(exceptions.length)lines.push(exceptions.join(' · '));
  return lines.join('\n');
}
