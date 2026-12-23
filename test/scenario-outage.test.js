import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fixture,owner,item,yes,response,start,link} from './helpers/scenarios.js';
import {ScenarioStore} from '../src/scenario-store.js';
import {ScenarioBudget} from '../src/scenario-budget.js';
import {threadCard,scenarioUsage} from '../src/scenario-cards.js';

const ten=(id=85)=>item(id,{minPlayers:10,maxPlayers:10});
const admin=s=>scenarioUsage(s).embeds[0].toJSON().description;
const privateText=/PRIVATE|SAMPLE-ONLY|Bearer|\.env|@everyone|15000000000000003/u;
const card=(step,f)=>threadCard(step,'a'.repeat(24),f.time()).content;
function conversation(f){
  let state={asking:'players'};
  return async(value,local=false)=>{
    const result=await f.service.turn(owner,value,state,local,yes);
    state=result.state;
    return {...result,text:card(result,f)};
  };
}
test('10PL outage is distinguished from zero results; early reminders are free and only the owner can retry after the pause',async t=>{
  const f=fixture(t,{handler:(body,n)=>n===1?new Response('PRIVATE_ERROR',{status:502}):response(body,[ten()])});
  const turn=conversation(f);
  const first=await turn('10');
  assert.equal(first.state.current.filters.players,10);
  for(const step of [first,await turn('もう一度'),await turn('同じ条件で再検索'),await turn('おすすめ'),await turn('1番を詳しく')]){
    assert.match(step.text,/10PL/);assert.match(step.text,/Web調査は完了していません/);
    assert.match(step.text,/登録済みの作品では一致が0件/);assert.match(step.text,/12:05:00/);
    assert.match(step.text,/もう一度/);assert.doesNotMatch(step.text,/何人|見つかりません|PRIVATE|502/);
  }
  f.advance(299999);await turn('リトライ');
  assert.equal(f.stats().minute,0);assert.equal(f.stats().userWeb,1);assert.equal(f.calls.length,1);
  f.advance(1);
  await assert.rejects(f.service.turn(owner,'再検索',first.state,false,async()=>false));
  assert.equal(f.calls.length,1);
  const result=await turn('もう一度！');
  assert.equal(f.calls.length,2);assert.equal(f.stats().userWeb,2);
  assert.deepEqual(JSON.parse(f.calls[1].body.input).conditions,{players:10});
  assert.equal(result.state.current.rows[0].title,ten().title);
  assert.match(result.text,/システム/);assert.doesNotMatch(result.text,/何人|不調|もう一度/);
});
test('a real empty result and DB-only search never ask for the supplied count, including list and back',async t=>{
  const f=fixture(t,{handler:body=>response(body,[])});
  const turn=conversation(f);
  const empty=await turn('１０ＰＬ');
  assert.match(empty.text,/今回の調査で条件に一致する作品/);
  assert.equal(empty.state.asking,'system');assert.equal(f.stats().blockedUntil,0);
  const local=await turn('DBのみ');
  assert.match(local.text,/DB内で/);assert.match(local.text,/システム/);
  const refined=await turn('CoC6 10PLで秘匿なし、無料');
  assert.deepEqual(refined.state.current.filters,{players:10,system:'CoC',edition:'6版',budget:0,secretHo:false});
  assert.match(refined.text,/予算は不問/);
  for(const step of [empty,local,refined,await turn('一覧'),await turn('戻る')]){
    assert.equal(step.text.match(/？/gu)?.length,1);
    assert.doesNotMatch(step.text,/何人|未完了|不調/);
  }
  await turn('最初から');await turn('なつかしい気分で遊べる物語がいい');
  assert.equal(f.calls.length,1);
});
test('one untrusted listing never hides another verified product or enters storage; conflicting duplicates fail closed',async t=>{
  const f=fixture(t,{handler:body=>{
    const r=response(body,[ten(9),ten(10),item(31,{summary:'@everyone PRIVATE'})]);
    r.output[1].action.sources=r.output[1].action.sources.filter(s=>s.url!==link(10));
    return r;
  }});
  const found=await f.search('10PL');
  assert.deepEqual(found.rows.map(r=>r.sourceUrl),[link(9)]);assert.match(found.note,/2件/);
  assert.equal(f.stats().blockedUntil,0);
  const stored=await f.search('CoC',owner,{local:true});
  assert.deepEqual(stored.rows.map(r=>r.sourceUrl),[link(9)]);
  assert.doesNotMatch(JSON.stringify([found,stored]),privateText);
  const bad=fixture(t,{handler:body=>response(body,[ten(),{...ten(),price:1}])});
  assert.deepEqual((await bad.search('10PL')).rows,[]);
  assert.equal(bad.stats().lastFailure.code,'catalog');
});
test('interim Responses commentary is discarded, never evidence, never a replacement for one final answer',async t=>{
  for(const variant of ['valid','missing','second','malformed','uncited']){
    const f=fixture(t,{handler:body=>{
      const r=response(body,[ten()]);
      const final=r.output.at(-1);final.phase='final_answer';
      const progress={...final,phase:'commentary',content:[{type:'output_text',text:'PRIVATE 進捗 @everyone',
        annotations:[{type:'url_citation',url:ten().sourceUrl}]}]};
      if(variant==='missing')r.output.pop();
      if(variant==='second')r.output.push(final);
      if(variant==='malformed')progress.role='user';
      if(variant==='uncited')r.output[1].action.sources=[];
      r.output.unshift(progress);
      return r;
    }});
    const result=await f.search('10PL');
    assert.equal(result.rows.length,Number(variant==='valid'),variant);
    assert.equal(!!f.stats().blockedUntil,variant!=='valid',variant);
    if(variant==='uncited')assert.equal(f.stats().lastFailure.code,'source');
    assert.doesNotMatch(JSON.stringify(result),privateText);
  }
});
test('safe admin diagnostics distinguish transport, provider, incomplete response and rejection without a second call',async t=>{
  for(const [code,handler,hint] of [
    ['network',()=>{throw new Error('PRIVATE_NETWORK');},/通信/],
    ['timeout',()=>new Promise(()=>{}),/制限時間/],
    ['auth',()=>new Response('PRIVATE',{status:401}),/認証/],
    ['access',()=>new Response('PRIVATE',{status:403}),/権限/],
    ['model',()=>Response.json({error:{code:'model_not_found',message:'PRIVATE'}},{status:404}),/モデル/],
    ['quota',()=>Response.json({error:{code:'insufficient_quota',message:'PRIVATE'}},{status:429}),/残高/],
    ['rate',()=>Response.json({error:{code:'PRIVATE'}},{status:429}),/短時間/],
    ['request',()=>Response.json({error:{message:'PRIVATE'}},{status:400}),/拒否/],
    ['provider',()=>new Response('PRIVATE',{status:503}),/稼働状況/],
    ['length',body=>response(body,[ten()],{status:'incomplete',incomplete_details:{reason:'max_output_tokens'}}),/出力上限/],
    ['usage',body=>response(body,[ten()],{usage:null}),/使用量を確認/],
    ['response',()=>new Response('PRIVATE'),/回答形式/],
    ['catalog',body=>response(body,[item(1,{summary:'未確認'})]),/安全性/],
  ]){
    const f=fixture(t,{handler,timeout:code==='timeout'?20:3000});
    const result=await f.search('10PL');
    assert.equal(f.stats().lastFailure.code,code);const text=admin(f.stats());
    assert.match(text,hint);assert.match(text,/直近の失敗/);
    assert.doesNotMatch(text,privateText);assert.doesNotMatch(JSON.stringify(result),privateText);
    assert.doesNotMatch(result.note,hint);
    await f.search('3PL');assert.equal(f.calls.length,1);
    assert.equal(f.stats().unknown,Number(!['length','catalog'].includes(code)));
  }
});
test('old bill state and new diagnosis survive reopening without keeping the error body or touching a saved item',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'scenario-outage-')),path=join(dir,'scenarios.sqlite');
  t.after(()=>rm(dir,{force:true,recursive:true}));
  let store=new ScenarioStore(path,{starter:false});
  const old=new ScenarioBudget(store.db,{});
  const sent=old.reserve('web',owner.guild,owner.user,start);
  old.finish(sent,null,true,start);
  store.db.exec('DROP TABLE last_failure');
  const legacy={...ten()};delete legacy.standardPlayers;
  store.db.prepare('INSERT INTO scenarios VALUES (?,?,?,?)').run(owner.guild,legacy.sourceUrl,JSON.stringify(legacy),start);
  store.save(owner.guild,owner.user,legacy.sourceUrl,true,start);
  store.close();
  const f=fixture({after(){}},{path,handler:()=>{
    f.advance(28500);
    return Response.json({error:{code:'insufficient_quota',message:'PRIVATE @everyone Bearer test'}},{status:429});
  }});
  try{
    assert.match(admin(f.stats()),/旧版の記録/);assert.equal(f.stats().lastFailure.code,'legacyUnknown');
    assert.equal(f.stats().held,sent.held);assert.equal(f.stats().blockedUntil,start+300000);
    assert.equal(f.service.list(owner)[0].standardPlayers,null);
    f.advance(300000);
    const fallback=await f.search('10PL');
    assert.equal(fallback.rows[0].title,legacy.title);
    assert.match(admin(f.stats()),/28\.5秒/);
  }finally{f.service.close();}
  store=new ScenarioStore(path,{starter:false});
  const next=new ScenarioBudget(store.db,{});
  const failure=next.stats(owner.guild,owner.user,start+330000).lastFailure;
  assert.equal(failure.code,'quota');assert.equal(failure.elapsed,28500);
  assert.equal(store.list(owner.guild,owner.user)[0].title,ten().title);
  store.close();
  // The user's bookmark needs their Discord ID. No provider text belongs on disk.
  const disk=(await readFile(path)).toString('latin1');
  assert.equal(/PRIVATE|Bearer|@everyone|SAMPLE-ONLY|insufficient_quota/u.test(disk),false);
});
