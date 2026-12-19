import test from 'node:test';
import assert from 'node:assert/strict';
import {createBeatApiDiceJudge,beatApiDiceSample} from '../src/beatapi-dice.js';
import {jevDiagnosticsScreen,safeJevProbe} from '../src/jev-diagnostics.js';
import {diagnosticActions} from '../src/diagnostics.js';
import {createAdminController} from '../src/admin.js';
const key='fixture-not-a-real-api-key',reply=(score=.91,model='jev-1.14')=>new Response(JSON.stringify({model,answers:{should_roll:{type:'noul',noul:score}}}),{headers:{'Content-Type':'application/json'}});
const config={configured:true,model:'jev-1.14',last:'ready'};
test('a manual probe really calls the normal Noul contract with only the fixed sample, including for a negative decision',async()=>{
  for(const score of [0,.5,.91]){
    let calls=0,clock=100;const j=createBeatApiDiceJudge({apiKey:key,now:()=>clock,wallNow:()=>123456,fetcher:async(_,o)=>{calls++;clock+=42;const body=JSON.parse(o.body);assert.deepEqual(body.state,{text:beatApiDiceSample});assert.equal(body.questions.should_roll.type,'noul');return reply(score);}});
    const r=await j.probe({text:'PRIVATE_TEXT',userId:'PRIVATE_USER'});assert.equal(calls,1);assert.deepEqual(r,{status:score===0?'deny':score===.5?'uncertain':'allow',model:'jev-1.14',score,attempts:['jev-1.14'],elapsedMs:42,checkedAt:123456,retryAfterSeconds:0});
    const p=JSON.stringify(jevDiagnosticsScreen({id:'s',jevToken:'token',jevConfig:config,jevResult:r}));assert.match(p,/接続成功/);assert.match(p,/42ms/);assert.match(p,score>=.75?/返信する判定/:/見送る判定/);assert.doesNotMatch(p,/PRIVATE_|fixture-not/);
  }
});
test('probe results belong to their own request even if a concurrent chat decision finishes last',async()=>{
  let completeProbe,completeChat,calls=0;const j=createBeatApiDiceJudge({apiKey:key,fetcher:()=>new Promise(resolve=>{if(++calls===1)completeProbe=resolve;else completeChat=resolve;})});
  const p=j.probe(),chat=j.decide('それ1d100');completeProbe(reply(.1));const result=await p;completeChat(reply(.99));assert.equal(await chat,true);assert.equal(j.snapshot().lastScore,.99);assert.equal(result.score,.1);assert.equal(result.status,'deny');
});
test('probe and chat share the paid rate limit and each authorized attempt contacts only the live model',async()=>{
  let stamp=0;const calls=[];
  const j=createBeatApiDiceJudge({apiKey:key,now:()=>stamp,fetcher:async(_,o)=>{calls.push(JSON.parse(o.body).model);return calls.length===1?new Response('PRIVATE_ERROR',{status:429,headers:{'Retry-After':'30'}}):reply();}});
  const r=await j.probe();assert.deepEqual(r.attempts,['jev-1.14']);assert.equal(r.status,'rate-limit');
  assert.equal(await j.decide('それ1d100'),false);
  stamp=30000;assert.equal((await j.probe()).status,'allow');assert.deepEqual(calls,['jev-1.14','jev-1.14']);
});
test('probe has a shared ten second cooldown and never queues or repeats an unknown request',async()=>{
  let stamp=0,calls=0;const j=createBeatApiDiceJudge({apiKey:key,now:()=>stamp,timeoutMs:10,fetcher:async()=>{calls++;return new Promise(()=>{});}});
  const first=j.probe();assert.equal((await j.probe()).status,'test-cooldown');assert.equal((await first).status,'timeout');assert.equal(calls,1);assert.equal((await j.probe()).retryAfterSeconds,10);stamp=10001;assert.equal((await j.probe()).status,'timeout');assert.equal(calls,2);
});
test('unconfigured probes and model cooldowns make no calls, and never turn authentication failures into paid requests',async()=>{
  let calls=0;for(const options of [{},{apiKey:key,model:'unapproved'}]){const j=createBeatApiDiceJudge({...options,fetcher:()=>{calls++;assert.fail('must not send');}});assert.ok(['disabled','configuration-error'].includes((await j.probe()).status));}assert.equal(calls,0);
  const j=createBeatApiDiceJudge({apiKey:key,fetcher:async()=>{calls++;return new Response(key,{status:401});}});assert.equal((await j.probe()).status,'http-error');assert.equal(calls,1);assert.doesNotMatch(JSON.stringify(j.snapshot()),/fixture-not/);
});
test('fresh authorization is required before billing the manual probe',async()=>{
  let calls=0,allowed=false;
  const j=createBeatApiDiceJudge({apiKey:key,fetcher:async()=>{calls++;return reply();}});
  const result=await j.probe({beforeRequest:async()=>allowed});assert.equal(result.status,'cancelled');assert.equal(calls,0);assert.deepEqual(result.attempts,[]);
});
test('the total deadline covers authorization waits and a late guard cannot start a paid request',async()=>{
  let release,calls=0;const j=createBeatApiDiceJudge({apiKey:key,timeoutMs:10,fetcher:async()=>{calls++;return reply();}});
  const r=await j.probe({beforeRequest:()=>new Promise(resolve=>{release=resolve;})});assert.equal(r.status,'timeout');
  assert.equal(j.snapshot().last,'preflight-timeout');assert.equal(j.snapshot().retryAfterSeconds,0);assert.equal(j.snapshot().usage.probes,0);
  assert.match(JSON.stringify(jevDiagnosticsScreen({id:'s',jevToken:'test',jevResult:r,jevConfig:j.snapshot()})),/Jevへは送っていません/);
  release(true);await new Promise(resolve=>setImmediate(resolve));assert.equal(calls,0);
});
test('result rendering whitelists every field and remains compact for success, disabled, failure and hostile input',()=>{
  const bad={status:key,model:key,score:Infinity,attempts:[key,key,key],elapsedMs:NaN,checkedAt:Infinity,retryAfterSeconds:Infinity,key,text:'PRIVATE_TEXT',error:'PRIVATE_ERROR'};
  assert.deepEqual(safeJevProbe(bad),{status:'invalid-response',model:null,score:null,attempts:[],elapsedMs:null,checkedAt:null,retryAfterSeconds:0});
  for(const result of [null,bad,{status:'no-credits',model:'jev-1.14',attempts:['jev-1.14'],elapsedMs:100,checkedAt:123456},{status:'allow',score:.91,model:'jev-1.14',elapsedMs:100}]){
    const p=jevDiagnosticsScreen({id:'s',jevToken:'t',jevConfig:config,jevResult:result});const json=JSON.stringify(p);assert.doesNotMatch(json,/fixture-not|PRIVATE_|NaN|Infinity/);assert.ok(p.embeds[0].toJSON().description.length<1500);assert.equal(p.components.length,2);assert.deepEqual(p.components.map(row=>row.toJSON().components.map(b=>b.label)),[['文章を確認','有料で試す'],['診断へ']]);
  }
  const p=jevDiagnosticsScreen({id:'s',jevToken:'t',jevConfig:{configured:false,model:'jev-1.14',last:'disabled'}});assert.equal(p.components[0].toJSON().components[1].disabled,true);assert.ok(!p.components[0].toJSON().components[0].disabled);assert.match(JSON.stringify(p),/BEATAPI_API_KEY/);
  const free=createBeatApiDiceJudge({apiKey:key,model:'jev-1.14-free',paidFallback:false});
  const paused=jevDiagnosticsScreen({id:'s',jevToken:'t',jevConfig:free.snapshot()});assert.equal(paused.components[0].toJSON().components[1].disabled,true);assert.ok(!paused.components[0].toJSON().components[0].disabled);assert.match(JSON.stringify(paused),/無料限定/);
});
function harness({probe,access=async()=>true,jevAccess,state=config}={}){
  const j=probe?{snapshot:()=>state,probe}:createBeatApiDiceJudge({apiKey:key,fetcher:async()=>reply()});
  const c=createAdminController({settings:{get:()=>({})},guild:{},jevTest:j,jevAccess,access}),s=c.sessions.create('admin');s.view='diagnostics';s.originChannelId='channel';s.diagnostics={voice:{},channels:[],dice:{enabled:true,fullContent:true,judge:state}};
  const event=(action,values)=>({customId:`admin:${s.id}:${action}`,values,user:{id:'admin'},channelId:'channel',message:{},isChatInputCommand:()=>false,isModalSubmit:()=>false,async deferReply(){this.deferred=true;},async deferUpdate(){this.deferred=true;},async editReply(p){this.result=p;},async reply(p){this.result=p;}});
  return {c,s,event};
}
test('the diagnostic picker opens the trial, opening is free and running is explicit and single use',async()=>{
  let calls=0;const h=harness({probe:async({beforeRequest})=>{assert.equal(await beforeRequest(),true);calls++;return {status:'allow',model:'jev-1.14',score:.91,elapsedMs:42};}}),{c,s,event}=h;
  assert.ok(diagnosticActions(s).some(a=>a.value==='open-jev'));const open=event('diagnostics-action',['open-jev']);await c.handle(open);assert.equal(s.view,'jev-test');assert.equal(calls,0);assert.match(JSON.stringify(open.result),/Jevを試す/);
  const old=s.jevToken,run=event(`jev-run:${old}`);await c.handle(run);assert.equal(calls,1);assert.match(JSON.stringify(run.result),/接続成功/);assert.notEqual(s.jevToken,old);
  const replay=event(`jev-run:${old}`);await c.handle(replay);assert.equal(calls,1);assert.match(JSON.stringify(replay.result),/最新のJev接続試験/);await c.handle(event('nav-diagnostics'));assert.equal(s.view,'diagnostics');assert.equal(calls,1);
});
test('probe must not disclose results after admin access, session lifetime or session ownership changes',async()=>{
  for(const change of ['permission','expiry','replacement']){
    let allowed=true;const h=harness({access:async()=>allowed,probe:async()=>{if(change==='permission')allowed=false;else if(change==='expiry')h.s.expires=0;else h.c.sessions.create('admin');return {status:'allow',model:'jev-1.14',score:.99};}});
    await h.c.handle(h.event('open-jev'));const i=h.event(`jev-run:${h.s.jevToken}`);await h.c.handle(i);assert.equal(h.s.jevResult,null);assert.doesNotMatch(JSON.stringify(i.result),/接続成功|0\.9900/);assert.match(JSON.stringify(i.result),/権限/);
  }
});
test('wrong users, channels, screen and tokens never start a probe, including overlapping clicks',async()=>{
  let calls=0,release;const h=harness({probe:()=>{calls++;return new Promise(resolve=>{release=resolve;});}});await h.c.handle(h.event('open-jev'));
  for(const alter of [i=>{i.user.id='other';},i=>{i.channelId='other';},i=>{i.customId=`admin:${h.s.id}:jev-run:wrong`; }]){const i=h.event(`jev-run:${h.s.jevToken}`);alter(i);await h.c.handle(i);assert.equal(calls,0);}
  const old=h.s.jevToken,first=h.c.handle(h.event(`jev-run:${old}`));await new Promise(resolve=>setImmediate(resolve));await h.c.handle(h.event(`jev-run:${old}`));assert.equal(calls,1);release({status:'allow',model:'jev-1.14',score:.99});await first;
  h.s.view='diagnostics';await h.c.handle(h.event(`jev-run:${h.s.jevToken}`));assert.equal(calls,1);
});
test('session replacement during an awaited role fetch is checked again before an external request',async()=>{
  let mutate=false,sent=0;const h=harness({access:async()=>{if(mutate){mutate=false;h.c.sessions.create('admin');}return true;},probe:async({beforeRequest})=>{mutate=true;if(await beforeRequest())sent++;return {status:'cancelled'};}});
  await h.c.handle(h.event('open-jev'));const i=h.event(`jev-run:${h.s.jevToken}`);await h.c.handle(i);assert.equal(sent,0);assert.equal(h.s.jevResult,null);assert.doesNotMatch(JSON.stringify(i.result),/接続成功/);
});

async function openPreview({c,s,event},value){
  const open=event(`form-jev-preview:${s.jevToken}`);
  open.showModal=async m=>{open.modal=m.toJSON();};
  await c.handle(open);
  assert.match(open.modal.title,/無料/);
  assert.ok(open.modal.custom_id.startsWith(`admin:${s.id}:submit-jev-preview:`));
  const submit=event(open.modal.custom_id.split(':').slice(2).join(':'));
  submit.isModalSubmit=()=>true;submit.fields={getTextInputValue:key=>{assert.equal(key,'value');return value;}};
  return submit;
}
test('admin preview classifies with the chat rules, costs nothing and never reflects or retains the input',async()=>{
  let calls=0;
  const h=harness({probe:()=>{calls++;}}),{c,s,event}=h;
  await c.handle(event('open-jev'));
  for(const [input,expected] of [
    ['1D10ふってもらってもいい？',/Bot内で抽選/],['ダイス振って',/入力案内を返信/],['PRIVATE_1 1d10かな',/Jevの判定対象/],
    ['ダイスってどうする',/Jevの判定対象.*入力案内/],['さっき1d6で3出たよ',/結果の報告/],['PRIVATE_2',/関係する式/],
    ['あ'.repeat(26)+'1d10',/30文字未満/],['9'.repeat(35)+'d10',/入力案内/],['`1d10`',/リンク/],
  ]){
    const old=s.jevToken,submit=await openPreview(h,input);
    await c.handle(submit);
    assert.notEqual(s.jevToken,old);assert.equal(s.jevFormToken,undefined);
    assert.match(submit.result.embeds[0].toJSON().description,expected,input);
    assert.doesNotMatch(JSON.stringify([s,submit.result]),/PRIVATE_|fixture-not/);
    assert.equal(calls,0);assert.equal(s.jevResult,null);
  }
});
test('admin preview reports disabled chat, mention-only access and free-only mode without a probe',async()=>{
  let calls=0;
  const h=harness({probe:()=>{calls++;},state:createBeatApiDiceJudge({apiKey:key,paidFallback:false}).snapshot()});
  await h.c.handle(h.event('open-jev'));
  h.s.diagnostics.dice.fullContent=false;
  const a=await openPreview(h,'それ1d6');await h.c.handle(a);
  assert.match(JSON.stringify(a.result),/メンションが必要/);assert.match(JSON.stringify(a.result),/使えないため見送り/);
  h.s.diagnostics.dice.enabled=false;
  const b=await openPreview(h,'1d6');await h.c.handle(b);
  assert.match(JSON.stringify(b.result),/OFF/);assert.equal(calls,0);
});
test('invalid, replaced, stale or replayed preview forms never read text or authorize a paid request',async()=>{
  let paid=0,reads=0,allowed=true;
  const h=harness({access:async()=>allowed,probe:async()=>{paid++;return {status:'deny',model:'jev-1.14',score:0};}}),{c,s,event}=h;
  await c.handle(event('open-jev'));
  const old=await openPreview(h,'test'),token=s.jevToken;
  const current=await openPreview(h,'test');
  const trySubmit=async(input,extra={})=>{
    const i={...input,...extra,fields:{getTextInputValue:()=>{reads++;return 'PRIVATE_3';}}};await c.handle(i);
    assert.match(JSON.stringify(i.result),/操作できませんでした/);assert.equal(reads,0);
  };
  await trySubmit(old);await trySubmit(current,{user:{id:'other'}});await trySubmit(current,{channelId:'elsewhere'});
  await trySubmit(current,{isModalSubmit:()=>false});allowed=false;await trySubmit(current);allowed=true;
  await c.handle(current);await trySubmit(current);await c.handle(event(`jev-run:${token}`));assert.equal(paid,0);
  const stale=await openPreview(h,'other');await c.handle(event(`jev-run:${s.jevToken}`));assert.equal(paid,1);
  await trySubmit(stale);
  const left=await openPreview(h,'other');await c.handle(event('nav-diagnostics'));await trySubmit(left);
  assert.equal(paid,1);
});
test('a near-threshold denial never displays as an approval and only known reason codes are rendered',()=>{
  for(const score of [.74999,.7499999]){
    const p=jevDiagnosticsScreen({id:'s',jevToken:'t',jevConfig:config,jevResult:{status:'uncertain',score,model:'jev-1.14'},jevPreview:'PRIVATE_PREVIEW'});
    const value=p.embeds[0].toJSON().description;
    assert.match(value,/0\.75未満/);assert.doesNotMatch(value,/0\.7500|PRIVATE_/);assert.match(value,/見送る判定/);
  }
  assert.equal(safeJevProbe({status:['disabled']}).status,'invalid-response');
});

test('a free preview stays local while the paid test requires fresh authority over the shared connection',async()=>{
  for(const loss of ['initial','before-send','after-send','never']){
    let allowed=loss!=='initial',entered=0,sent=0;
    const h=harness({jevAccess:async()=>{if(!allowed)throw new Error('PRIVATE_AUTH');return true;},probe:async({beforeRequest})=>{
      entered++;if(loss==='before-send')allowed=false;
      if(await beforeRequest())sent++;
      if(loss==='after-send')allowed=false;
      return {status:'allow',model:'jev-1.14',score:.98,elapsedMs:12};
    }});
    await h.c.handle(h.event('open-jev'));
    const local=await openPreview(h,'1d6ふってくれないかな？');await h.c.handle(local);
    assert.match(JSON.stringify(local.result),/Bot内で抽選/);assert.equal(entered,0);
    const trial=h.event(`jev-run:${h.s.jevToken}`);await h.c.handle(trial);
    assert.equal(entered,loss==='initial'?0:1);assert.equal(sent,['never','after-send'].includes(loss)?1:0);
    if(loss==='never')assert.match(JSON.stringify(trial.result),/接続成功/);
    else assert.doesNotMatch(JSON.stringify(trial.result),/0\.9800|接続成功|PRIVATE_AUTH/);
  }
});

test('the detailed score bands stay available for free with the threshold separated and no raw values',()=>{
  const p=jevDiagnosticsScreen({id:'s',jevToken:'t',jevConfig:{...config,tally:{bands:[1,2,3,4,5],failed:1,secret:'PRIVATE_TOKEN'}}});
  const [total,denied,approved]=p.embeds[0].toJSON().fields;
  assert.match(total.name,/15件 · 失敗1件/);assert.match(denied.value,/0\.65〜0\.75 · 3件/);
  assert.match(approved.value,/0\.75〜0\.90 · 4件/);assert.doesNotMatch(JSON.stringify(p),/PRIVATE_TOKEN/);
});
