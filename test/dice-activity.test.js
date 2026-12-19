import test from 'node:test';
import assert from 'node:assert/strict';
import {diceWorkload} from '../scripts/dice-workload.js';
import {createBeatApiDiceJudge} from '../src/beatapi-dice.js';
import {createChatDice} from '../src/chat-dice.js';
import {createDiceActivity,safeDiceActivity,diceActivitySummary} from '../src/dice-activity.js';
import {routeDiceMessage} from '../src/roll-route.js';
import {createDiagnostics,diagnosticsScreen} from '../src/diagnostics.js';

const ambiguous='この1d10どうしよう';
test('a fixed offline workload suppresses nonrequests and reduces repeated lookups without dropping replies',async()=>{
  const {short,localBurst,sharedBurst,edited}=await diceWorkload();
  assert.equal(short.count,54);assert.equal(short.sends,4);assert.equal(short.routes.local,22);assert.equal(short.routes.guide,1);
  assert.equal(short.replies,27);assert.equal(short.discord,217);
  assert.equal(localBurst.discord,16);assert.equal(localBurst.replies,4);
  assert.equal(sharedBurst.sends,1);assert.equal(sharedBurst.replies,4);assert.ok(sharedBurst.discord<=40);
  assert.equal(edited.sends,0);assert.equal(edited.replies,0);assert.equal(edited.discord,8);
});
test('polite negative questions, soft requests and elongated imperatives do not pay for a classification',()=>{
  for(const left of ['1d6','２Ｄ１０＋２','4d6kh3','サイゼロール','！サイゼロール']){
    for(const right of ['やって','オナシャス','ふってくれないかな？','振ってくれないかなぁ？','ふってくんない？','振っていただけないでしょうか','を振ってもらえると助かります','ふってくれるとうれしい！','お願いしまーす','ふってみよ','振ってちょ']){
      const input=left+right,route=routeDiceMessage(input);
      assert.equal(route?.kind,'local',input);assert.ok(!route.request.error,input);assert.equal(!!route.request.showMenu,left.startsWith('！'));
    }
    for(const right of ['ふってくれない','ふってもいい？','ふっちゃだめ','振っちゃ駄目！','ふってはダメ','振ってくれてありがとう','ふっておいたよ','ふってくれました！','の読み方教えて','の設定どこ','の仕様','再掲']){
      assert.equal(routeDiceMessage(left+right),null,left+right);
    }
  }
  for(const text of ['ロール お願いします','ロール 付与して','テーブルロールを買う','1d6で6出たから成功','ダイスの設定どこ','1d6ってどう打つの？'])assert.equal(routeDiceMessage(text),null,text);
  for(const text of [ambiguous,'それ1d6','サイゼロールにする？','1d6ふってもらうか迷う'])assert.equal(routeDiceMessage(text).kind,'judge');
});
function fixture({judge,timeoutMs=3000}={}){
  const records=[],messages=new Map(),replies=[];
  const channel={id:'room',guildId:'guild',isTextBased:()=>true,permissionsFor:()=>({has:()=>true}),
    messages:{async fetch({message,force,cache}){assert.equal(force,true);assert.equal(cache,false);records.push('post:'+message);return messages.get(message);}}};
  const guild={id:'guild',members:{async fetch({user,force}){assert.ok(force);records.push('member:'+user);return {id:user,user:{id:user,bot:false}};},
    async fetchMe({force}){assert.ok(force);records.push('me');return {};}},
    channels:{async fetch(id,{force}){assert.ok(force);records.push('channel:'+id);return channel;}}};
  const provider=judge??createBeatApiDiceJudge({apiKey:'dummy',timeoutMs,fetcher:async()=>{
    records.push('external');return Response.json({model:'jev-1.14',answers:{should_roll:{type:'noul',noul:.92}}});
  }});
  let seq=0,now=0;
  const controller=createChatDice({guild,judge:provider,now:()=>now,random:min=>min});
  const post=(content,user='user',options={})=>{
    const id=String(++seq),message={id,guildId:guild.id,channelId:channel.id,author:{id:user,bot:false},content,reply:async m=>replies.push(m)};
    messages.set(id,{...message,...options});return controller.onMessage(message);
  };
  return {records,messages,replies,controller,post,guild,channel,provider,advance:ms=>now+=ms};
}
test('source identity and content are checked before disclosure and before the second round of permission reads',async()=>{
  for(const wrong of [{id:'other'},{channelId:'other'},{guildId:'other'},{content:'changed'},{author:{id:'other'}},{partial:true},{system:true},{webhookId:'hook'}]){
    const f=fixture();await f.post(ambiguous,'user',wrong);
    assert.deepEqual(f.records,['member:user','me','channel:room','post:1']);
    assert.equal(f.replies.length,0);assert.equal(f.controller.snapshot().changed,1);
  }
});
test('lookups that have already started cannot be joined by a later post for the same member and channel',async()=>{
  const f=fixture(),started=Promise.withResolvers(),resume=Promise.withResolvers();
  let calls=0;
  f.guild.members.fetchMe=async()=>{if(++calls===1){started.resolve();await resume.promise;}return {};};
  const first=f.post('1d6');await started.promise;
  await f.post('1d6');assert.equal(calls,3);assert.equal(f.replies.length,1);
  resume.resolve();await first;assert.equal(calls,4);assert.equal(f.replies.length,2);
});
test('a timed-out Jev source check cannot launch more Discord reads once the delayed read returns',async()=>{
  for(const slow of ['member','source']){
    const f=fixture({timeoutMs:20}),waiting=Promise.withResolvers();
    if(slow==='member')f.guild.members.fetch=()=>waiting.promise;
    else f.channel.messages.fetch=()=>waiting.promise;
    await f.post(ambiguous);assert.equal(f.provider.snapshot().last,'preflight-timeout');
    const issued=[...f.records];
    waiting.resolve(slow==='member'?{user:{id:'user',bot:false}}:f.messages.get('1'));
    await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(f.records,issued);assert.ok(!issued.includes('external'));assert.equal(f.replies.length,0);
  }
});
test('counters retain confirmed local replies, shared decisions, rate limits and uncertain delivery without private fields',async()=>{
  const f=fixture();
  await f.post('1d6','PRIVATE_USER');await f.post('ダイス振って','PRIVATE_USER');await f.post(ambiguous,'PRIVATE_USER');await f.post('1d10','PRIVATE_USER');
  await f.post(ambiguous,'another');await f.post('1d10','another',{reply:async()=>{throw new Error('PRIVATE_ERROR');}});
  assert.equal(f.provider.snapshot().usage.chat,1);
  const totals=f.controller.snapshot();assert.deepEqual(totals,{local:1,guide:1,candidates:2,assisted:2,throttled:1,changed:0,unknown:1});
  assert.doesNotMatch(JSON.stringify(totals),/PRIVATE|どうしよう/);
  totals.local=1000;assert.equal(f.controller.snapshot().local,1);
  f.advance(15*60000);assert.ok(Object.values(f.controller.snapshot()).every(n=>n===0));
});
test('a disabled adapter does not consume allowance for an obvious roll',async()=>{
  const f=fixture({judge:createBeatApiDiceJudge({apiKey:''})});
  for(let n=0;n<6;n++)await f.post(ambiguous);
  assert.deepEqual(f.records,[]);await f.post('1d100');assert.equal(f.replies.length,1);assert.equal(f.controller.snapshot().throttled,0);
});
test('diagnostics distinguish server counters from bot API usage and do not include arbitrary state',async()=>{
  const activity=createDiceActivity(()=>0);activity.record('local');activity.record('PRIVATE_FIELD');
  const raw={...activity.snapshot(),guide:NaN,approved:'PRIVATE_FIELD',message:'PRIVATE_TEXT',throttled:-1,unknown:Infinity};
  const safe=safeDiceActivity(raw);assert.equal(safe.local,1);assert.equal(safe.unknown,0);assert.equal(safe.guide,0);assert.equal(safe.throttled,0);
  assert.doesNotMatch(diceActivitySummary(raw),/NaN|Infinity|PRIVATE/);
  const diagnose=createDiagnostics({settings:{get:()=>({voice:false,lobbyId:null,targetIds:[]})},capacity:async()=>null,guild:{channels:{fetch:async()=>new Map()},members:{fetchMe:async()=>({})}},
    version:'8.8.0',pendingCount:()=>0,components:async()=>({python:true,runtime:true,model:true,dictionary:true}),
    diceState:()=>({enabled:true,fullContent:true,activity:raw,judge:createBeatApiDiceJudge({apiKey:'dummy'}).snapshot()})});
  const diagnostics=await diagnose(),screen=diagnosticsScreen({id:'test',diagnosticTab:'dice',diagnostics});
  assert.deepEqual(diagnostics.dice.activity,safe);
  const text=screen.embeds[0].toJSON().description;
  assert.match(text,/このサーバー · 直近約15分/);assert.match(text,/Bot内で抽選 1件/);assert.match(text,/API送信（Bot全体）/);
  assert.doesNotMatch(JSON.stringify(diagnostics)+text,/PRIVATE|NaN|Infinity/);
});
