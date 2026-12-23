import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ScenarioBudget,billingPeriod,defaults,scenarioCost,scenarioLimits,reservation,readScenarioLimits,dollar} from '../src/scenario-budget.js';
import {ScenarioStore} from '../src/scenario-store.js';
import {owner,other,sub,start,usage,fixture,response,item} from './helpers/scenarios.js';

test('official standard prices apply to disjoint token classes; reasoning and search context are not added twice',()=>{
  const report={usage,output:[{type:'web_search_call',action:{type:'search'}},{type:'web_search_call',action:{type:'open_page'}}]};
  const a=scenarioCost('web',report);
  assert.equal(a.cost,700*1000+100*50+200*1250+200*5000+10000000);
  assert.deepEqual([a.input,a.output,a.cache,a.reason,a.searches,a.tools],[1000,200,100,120,1,2]);
  assert.equal(scenarioCost('web',{...report,tool_usage:{web_search:{num_requests:0}}}).cost,a.cost-10000000);
  assert.equal(scenarioCost('luna',{usage,output:[]}).cost,700*100+100*10+200*125+200*500);
  const larger=n=>({input_tokens:n,input_tokens_details:{cached_tokens:100,cache_write_tokens:300,
    cache_write_tokens_details:{ttl_30m_tokens:25,ttl_12h_tokens:275}},output_tokens:100});
  assert.equal(scenarioCost('rank',{usage:larger(272000),output:[]}).cost,271600*1000+100*50+25*1250+275*2500+100*5000);
  assert.equal(scenarioCost('web',{usage:larger(272001),output:[]}).cost,271601*2000+100*100+25*2500+275*5000+100*7500);
  assert.equal(scenarioCost('luna',{usage:larger(272001),output:[]}).cost,271601*200+100*20+25*250+275*500+100*750);
});
test('unreconcilable usage cannot release an unknown charge',()=>{
  for(const changes of [{input_tokens:-5},{input_tokens:3.2},{output_tokens:100},{total_tokens:1201},
    {output_tokens_details:{reasoning_tokens:500}},{input_tokens_details:{cached_tokens:1001}},
    {input_tokens_details:{cached_tokens:999,cache_write_tokens:5}},
    {input_tokens_details:{cached_tokens:200,cache_write_tokens:100,cache_write_tokens_details:{ttl_30m_tokens:0,ttl_12h_tokens:10}}}]){
    assert.throws(()=>scenarioCost('web',{output:[],usage:{...usage,...changes}}));
  }
  assert.throws(()=>scenarioCost('rank',{}));
  assert.throws(()=>scenarioCost('web',{usage,output:[],tool_usage:{web_search:{num_requests:-1}}}));
});
test('validated config exactly matches example and rejects secret fields or unsafe limits',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'scenario-config-')),file=join(dir,'scenario-search.json');
  t.after(()=>rm(dir,{force:true,recursive:true}));
  assert.deepEqual(JSON.parse(await readFile(new URL('../scenario-search.example.json',import.meta.url),'utf8')),defaults);
  assert.deepEqual(await readScenarioLimits(file),defaults);
  await writeFile(file,'{"billingDay":16,"maxWebCalls":2,"budgetUSD":0.21}');
  assert.deepEqual(await readScenarioLimits(file),{...defaults,billingDay:16,maxWebCalls:2,budgetUSD:0.21});
  for(const value of [[],null,{apiKey:'x'},{maxWebCalls:6},{maxWebCalls:0},{concurrent:-1},{budgetUSD:'90'},
    {budgetUSD:NaN},{budgetUSD:0.0000001},{billingDay:32},{billingDay:1.2},{noticeCooldownSeconds:1}])assert.throws(()=>scenarioLimits(value));
  await writeFile(file,'["bad"]');await assert.rejects(readScenarioLimits(file));
  await writeFile(file,' '.repeat(4097));await assert.rejects(readScenarioLimits(file));
});
test('daily and credit boundaries use JST midnight, including truncated billing dates and leap February',()=>{
  const japan=v=>Date.parse(v+'+09:00');
  for(const [when,billing,from,to] of [
    ['2028-02-28T23:59:59',31,'2028-01-31','2028-02-29'],['2028-02-29T00:00:00',31,'2028-02-29','2028-03-31'],
    ['2027-02-28T00:00:00',31,'2027-02-28','2027-03-31'],['2027-01-01T01:00:00',10,'2026-12-10','2027-01-10'],
    ['2027-12-31T23:59:59',1,'2027-12-01','2028-01-01']]){
    const bounds=billingPeriod(japan(when),billing);
    assert.equal(bounds.from,japan(from+'T00:00:00'));assert.equal(bounds.until,japan(to+'T00:00:00'));
    assert.equal(bounds.today,japan(when.slice(0,10)+'T00:00:00'));assert.equal(bounds.tomorrow-bounds.today,86400000);
  }
});
test('an outstanding request occupies shared funds before any reply, and blocks a second unaffordable call without Luna',async t=>{
  const {promise,resolve}=Promise.withResolvers(),entered=Promise.withResolvers();
  const f=fixture(t,{config:{budgetUSD:3},handler:async body=>{entered.resolve();await promise;return response(body,[item()]);}});
  const first=f.search();await entered.promise;
  assert.equal(f.stats().active,1);assert.equal(f.stats().held,reservation('web',defaults));
  for(const id of [other,sub]){
    const second=await f.search('CoC',id);assert.match(second.note,/予算/);
    assert.equal(f.stats(id).userWeb,id===sub?1:0);
  }
  assert.equal(f.calls.length,1);resolve();await first;
  const stats=f.stats();assert.equal(stats.held,0);assert.equal(stats.remaining,3*dollar-stats.cost);assert.ok(stats.cost>0);
});
test('two active searches are allowed across guilds but no third external call runs, even for a notice',async t=>{
  const done=Promise.withResolvers(),entered=Promise.withResolvers();
  const f=fixture(t,{handler:async(body,n)=>{if(n===2)entered.resolve();await done.promise;return response(body,[item(n)]);}});
  const searches=[f.search(),f.search('CoC',sub)];await entered.promise;
  assert.equal(f.stats().active,2);assert.equal(f.stats().held,2*reservation('web',defaults));
  const third=await f.search('CoC',other);
  assert.match(third.note,/混み合って/);assert.equal(f.stats(other).userWeb,0);assert.equal(f.calls.length,2);
  assert.equal((await f.search('CoC',other,{local:true})).source,'DB');
  done.resolve();await Promise.all(searches);assert.equal(f.stats().active,0);assert.equal(f.stats().held,0);
});
test('3 per rolling minute is per user across guilds; local searches have no web or API cost',async t=>{
  const f=fixture(t);
  for(let i=0;i<3;i++)assert.equal((await f.search('CoC',owner,{local:true})).source,'DB');
  const next=await f.search('CoC',sub,{local:true});assert.equal(next.blocked,true);assert.match(next.note,/12:01:00/);
  assert.equal(f.calls.length,0);assert.equal(f.stats().cost,0);assert.equal(f.stats().userWeb,0);
  f.advance(59999);assert.equal((await f.search('CoC',owner,{local:true})).blocked,true);
  f.advance(1);assert.equal((await f.search('CoC',owner,{local:true})).source,'DB');
});
test('daily slots and a lost response survive a restart; monthly rollover releases old reservations',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'scenario-usage-')),path=join(dir,'ledger.sqlite');
  t.after(()=>rm(dir,{force:true,recursive:true}));
  let db=new ScenarioStore(path),b=new ScenarioBudget(db.db,{billingDay:16,userWebDaily:1});
  const info=[owner.guild,owner.user,start];
  b.admit(...info);const sent=b.reserve('web',...info);db.close();
  db=new ScenarioStore(path);b=new ScenarioBudget(db.db,{billingDay:16,userWebDaily:1});t.after(()=>db.close());
  assert.equal(b.stats(...info).held,sent.held);assert.equal(b.stats(...info).unknown,1);assert.equal(b.stats(...info).minute,1);
  assert.equal(b.reserve('web',...info).reason,'user');
  const at=b.stats(...info).until;
  const next=b.stats(owner.guild,owner.user,at);assert.equal(next.held,0);assert.equal(next.userWeb,0);
  assert.equal(next.guildWeb,0);assert.equal(next.remaining,90*dollar);
});
test('a zero budget disables web, DB ranking and limit messages even when an API key is present',async t=>{
  const f=fixture(t,{starter:true,config:{budgetUSD:0}});
  f.set(Date.parse('2026-12-24T00:00:00Z'));
  assert.match((await f.search('CoC')).note,/予算/);
  assert.match((await f.search('最新のCoC')).note,/予算/);
  await f.search('CoC');assert.equal((await f.search('CoC')).blocked,true);
  assert.equal(f.calls.length,0);assert.equal(f.stats().requests,0);assert.equal(f.stats().userWeb,0);
});
test('daily personal and guild web caps are independent, reset at 00:00 JST and do not prevent DB-only use',async t=>{
  const f=fixture(t,{config:{userWebDaily:1,guildWebDaily:2,perMinute:20}});
  f.set(Date.parse('2027-03-31T23:59:58+09:00'));
  await f.search('CoC',owner);assert.match((await f.search('最新のCoC',sub)).note,/ひとり|あなた/);
  await f.search('CoC',other);
  const third={...other,user:'18000000000000008'};
  const blocked=await f.search('CoC',third);assert.match(blocked.note,/サーバー/);assert.match(blocked.note,/00:00:00/);
  assert.equal(f.stats().guildWeb,2);assert.equal(f.stats(sub).guildWeb,0);
  const local=await f.search('CoC',other,{local:true});assert.equal(local.rows.length,1);
  f.advance(2000);await f.search('CoC',owner);assert.equal(f.stats().guildWeb,1);assert.equal(f.stats().userWeb,1);
});
