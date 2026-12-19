import {polishMessage,themeForNamespace} from './ui.js';

const features={menu:'メニュー',voice:'入室・音声',game:'ゲーム',schedule:'予定表',trpg:'卓・キャラシ',densuke:'日程調整',admin:'管理'};
const firstResponse=new Set(['deferReply','deferUpdate','reply','update','showModal']);
const messageResponse=new Set(['reply','update','editReply','followUp']);
const maxSamples=200,windowMs=15*60*1000;
const elapsed=(start,now)=>Math.max(0,Math.round(now-start));
function distribution(values){
  const data=values.filter(Number.isSafeInteger).sort((a,b)=>a-b);
  if(!data.length)return null;
  const n=data.length;
  return {count:n,median:Math.round((data[Math.floor((n-1)/2)]+data[Math.floor(n/2)])/2),p95:data[Math.ceil(n*.95)-1]};
}
// One bounded window per guild. Never retain an interaction, user/channel ID,
// option, response, error body or clock timestamp from Discord.
export function createInteractionTiming({now=()=>performance.now(),wall=Date.now}={}){
  const samples=[];
  const trim=at=>{while(samples.length&&(samples[0].at<=at-windowMs||samples.length>maxSamples))samples.shift();};
  function observe(i,namespace){
    const began=now(),data={feature:themeForNamespace(namespace)??'menu'};
    if(Number.isSafeInteger(i.createdTimestamp))data.age=elapsed(i.createdTimestamp,wall());
    let ended=false,expired;
    for(const method of [...firstResponse,'editReply','followUp']){
      const original=i[method];if(typeof original!=='function')continue;
      i[method]=async(...args)=>{
        // A terminal callback error cannot be fixed by sending another reply.
        if(expired)throw expired;
        const initial=firstResponse.has(method);
        if(initial)data.before??=elapsed(began,now());
        try{
          if(messageResponse.has(method))polishMessage(args[0]);
          const result=await original.apply(i,args),ms=elapsed(began,now());
          if(initial)data.ack??=ms;
          if(method==='showModal'||messageResponse.has(method))data.display??=ms;
          return result;
        }catch(error){
          if(initial&&(error?.code===10062||error?.code===40060)){
            data.code=error.code;
            expired=Object.assign(new Error('この操作への応答は終了しています。'),{code:data.code});
          }else data.failed=true;
          throw error;
        }
      };
    }
    return ()=>{
      if(ended)return;ended=true;data.at=now();samples.push(data);trim(data.at);
    };
  }
  function snapshot(){
    trim(now());
    const values=key=>distribution(samples.map(item=>item[key]));
    const failures=samples.filter(item=>item.code||item.failed);
    const groups=Object.keys(features).flatMap(feature=>{
      const selected=samples.filter(s=>s.feature===feature);
      const display=distribution(selected.map(s=>s.display));
      return display?[{feature,...display}]:[];
    }).sort((a,b)=>b.p95-a.p95).slice(0,3);
    return {count:samples.length,age:values('age'),before:values('before'),ack:values('ack'),display:values('display'),
      failed:failures.length,expired:failures.filter(x=>x.code===10062).length,duplicate:failures.filter(x=>x.code===40060).length,groups};
  }
  return {observe,snapshot};
}
const valid=n=>Number.isSafeInteger(n)&&n>=0;
export function safeInteractionTiming(raw){
  if(!raw||!valid(raw.count)||raw.count>maxSamples||![raw.failed,raw.expired,raw.duplicate].every(n=>valid(n)&&n<=raw.count)||raw.expired+raw.duplicate>raw.failed)return null;
  const group=value=>value&&valid(value.count)&&value.count>0&&value.count<=raw.count&&valid(value.median)&&valid(value.p95)&&value.p95>=value.median?
    {count:value.count,median:value.median,p95:value.p95}:null;
  const groups=Array.isArray(raw.groups)?raw.groups.slice(0,3).flatMap(v=>typeof v?.feature==='string'&&Object.hasOwn(features,v.feature)&&group(v)?[{feature:v.feature,...group(v)}]:[]):[];
  return {count:raw.count,failed:raw.failed,expired:raw.expired,duplicate:raw.duplicate,groups,
    age:group(raw.age),before:group(raw.before),ack:group(raw.ack),display:group(raw.display)};
}
export function interactionSummary(raw){
  const d=safeInteractionTiming(raw);
  if(!d?.count)return 'まだ操作の記録がありません。メニューを開いてから「診断を更新」を押してください。';
  const metric=(label,item)=>`**${label}**　${item?`${item.median} / ${item.p95}ms（${item.count}件）`:'未計測'}`;
  const lines=[`**直近15分 · ${d.count}件**　応答エラー ${d.failed}件`];
  if(d.failed)lines.push(`10062（操作不明）${d.expired}件 · 40060（二重応答）${d.duplicate}件 · その他 ${d.failed-d.expired-d.duplicate}件`);
  lines.push('','**中央値 / 95%が収まる時間**',metric('届くまでの目安',d.age),metric('受信 → 応答開始',d.before),
    metric('受信 → 受付完了',d.ack),metric('受信 → 最初の表示',d.display));
  if(d.groups.length)lines.push('','**最初の表示に時間がかかった機能**',...d.groups.map(v=>metric(features[v.feature],v)));
  const advice=d.before?.p95>=1500?'受付前の処理が長めです。実行環境のCPU・メモリも確認してください。':
    d.expired||d.age?.p95>=1500||d.ack?.p95>=2500?'Discordへの接続状況とホストの時刻を確認してください。':
    d.display?.p95>=3000?'時間のかかる機能の権限・外部サービス・処理状況を確認してください。':'';
  lines.push('',...(advice?[advice]:[]),'最大200件。最初の表示は画面やフォームの送信完了までです。端末の描画や音声再生の時間は含みません。');
  return lines.join('\n');
}
