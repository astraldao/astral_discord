import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {createManualUpdater} from '../scripts/manual-update.js';
import {createUpdateClient} from '../src/update-client.js';
import {createVersionController,versionScreen} from '../src/version-ui.js';
import {createRestartController,restartScreen} from '../src/restart-ui.js';

const old='a'.repeat(40),fresh='b'.repeat(40),other='c'.repeat(40);
const current={sha:old,version:'1.0.0'},latest={sha:fresh,version:'2.0.0'};
const versionInfo=()=>({supported:true,current,latest,phase:'idle',checkedAt:100000});
const controls=m=>m.components.flatMap(r=>r.toJSON().components);
const deferred=()=>Promise.withResolvers();

test('the update target, age and process state are checked again after the awaited disk read',async()=>{
  for(const mode of ['replace','expire','reverse','close','during-check']){
    let now=0,count=0,read=0;
    const gate=deferred(),changed=deferred(),presence=[];
    const updater=createManualUpdater({
      current:()=>++read===2?gate.promise:current,now:()=>now,presence:value=>presence.push(value),
      latest:()=>++count===1?latest:changed.promise,schedule:()=>assert.fail('scheduled a stale target'),
    });
    await updater.request('check');
    const job=updater.request('start',fresh);
    now=mode==='expire'?600000:mode==='reverse'?-1:30000;
    let checking;
    if(mode==='close')updater.close();
    if(mode==='replace'||mode==='during-check')checking=updater.request('check');
    if(mode==='replace'){changed.resolve({...latest,sha:other});await checking;}
    gate.resolve(current);await assert.rejects(job);
    if(mode==='during-check'){changed.resolve({...latest,sha:other});await checking;}
    assert.ok(!presence.includes(true));assert.equal(updater.busy,false);
    if(['reverse','expire'].includes(mode))assert.equal((await updater.status()).expired,true);
    updater.close();
  }
});

test('the scheduled release is immutable even if the provider or a status consumer changes its copy',async()=>{
  let job,prepared;
  const returned={...latest},complete=deferred();
  const updater=createManualUpdater({current:()=>current,latest:()=>returned,schedule:fn=>{job=fn;},prepare:async sha=>{prepared=sha;return sha;},apply:async sha=>{complete.resolve(sha);return {rolledBack:false};}});
  const report=await updater.request('check');returned.sha=other;
  assert.throws(()=>{report.latest.sha=other;});await updater.request('start',fresh);job();
  assert.equal(await complete.promise,fresh);assert.equal(prepared,fresh);updater.close();
});

test('the shared worker serializes check and start across guilds without blocking status or leaking failed RPC errors',async()=>{
  const channel=new EventEmitter(),sent=[];
  channel.connected=true;channel.send=m=>sent.push(m);
  const client=createUpdateClient({channel,supported:true});
  const send=(n,data,error)=>channel.emit('message',{type:'update-rpc-result',id:sent[n].id,data,error});
  const a=client.request('start',fresh);
  for(const action of ['start','check','restart-start'])await assert.rejects(client.request(action,fresh));
  const b=client.request('status');send(1,'ok');assert.equal(await b,'ok');
  send(0,null,'PRIVATE_PATH');await assert.rejects(a,e=>!e.message.includes('PRIVATE_PATH'));
  const c=client.request('check');send(2,'ok');assert.equal(await c,'ok');
  channel.send=()=>{throw new Error('PRIVATE_PATH');};
  await assert.rejects(client.request('check'),e=>!e.message.includes('PRIVATE_PATH'));
  channel.send=m=>sent.push(m);
  const next=client.request('restart-start','{}');send(3,'ok');assert.equal(await next,'ok');
  client.close();await assert.rejects(client.request('check'));assert.equal(sent.length,4);
});

function event(customId='open',edit){
  return {customId,channelId:'channel',user:{id:'owner'},message:{flags:{has:()=>true}},async deferUpdate(){this.deferred=true;},
    async editReply(m){if(edit)await edit(m);this.result=m;},async followUp(m){this.followed=m;},
  };
}
function startingState(){
  return {running:{ASTRAL_BACKUP_TTS:'0',VOICEVOX_BACKUP_THREADS:'1'},effective:{ASTRAL_BACKUP_TTS:'1',VOICEVOX_BACKUP_THREADS:'2'},revision:'{}',pending:true};
}
async function setup(kind,options={}){
  const state=startingState(),requests=[];
  const store={snapshot:()=>structuredClone(state)};
  const rpc={request:async(action,value)=>{
    requests.push([action,value]);
    if(action.endsWith('start')&&options.start)return options.start(action);
    return structuredClone(options.data??versionInfo());
  }};
  const params={access:async()=>true,store,updater:rpc,rpc,supported:true,...options};
  const c=kind==='restart'?createRestartController(params):createVersionController(params);
  await c.open(event());
  const s=[...c.sessions.sessions.values()][0];
  const click=(action,edit)=>event(`${kind}:${s.id}:${s.turn}:${action}`,edit);
  const act=async(action,edit)=>{const i=click(action,edit);await c.handle(i);return i;};
  return {c,s,click,act,state,requests,starts:()=>requests.filter(([action])=>action.endsWith('start'))};
}

for(const kind of ['updates','restart']){
  test(`${kind} cannot reuse a dispatched confirmation after an RPC timeout or a failed Discord edit`,async()=>{
    for(const mode of ['rpc','edit']){
      const f=await setup(kind,{start:async()=>{if(mode==='rpc')throw new Error('PRIVATE_RPC');return versionInfo();}});
      await f.act('confirm');assert.ok(f.s.confirm);
      let edits=0;
      const i=f.click('start',()=>{if(mode==='edit'&&++edits===1)throw new Error('PRIVATE_DISCORD');});
      await f.c.handle(i);
      assert.match(JSON.stringify(i.result),/受付結果を確認できません/);
      assert.doesNotMatch(JSON.stringify(i.result),/PRIVATE|:start"|:check"/);
      const button=controls(i.result).find(b=>b.custom_id.endsWith(':status'));
      assert.equal(f.s.confirm,false);assert.equal(f.s.target,null);
      await f.c.handle(event(i.customId));await f.act('start');await f.c.handle(event(button.custom_id));
      assert.deepEqual(f.starts(),[[kind==='updates'?'start':'restart-start',kind==='updates'?fresh:'{}']]);
      assert.equal(f.requests.at(-1)[0],kind==='updates'?'status':'restart-status');
    }
  });
  test(`${kind} revalidates after preflight and never displays another guild's activity details`,async()=>{
    for(const mode of ['busy','expired','replaced','permission','turn','error','revision']){
      let allowed=true,reason=null;
      const f=await setup(kind,{blocker:()=>reason,access:async()=>allowed,beforeStart:async()=>{
        if(mode==='busy')reason='reading';
        if(mode==='expired')f.s.expires=0;
        if(mode==='replaced')f.c.sessions.sessions.delete(f.s.id);
        if(mode==='permission')allowed=false;
        if(mode==='turn')f.s.turn++;
        if(mode==='error')throw new Error('PRIVATE_MESSAGE');
        if(mode==='revision'){f.state.revision='{"VOICEVOX_BACKUP_THREADS":"4"}';f.s.data.latest.sha=other;}
      }});
      await f.act('confirm');const i=await f.act('start');
      assert.equal(f.starts().length,0,mode);
      assert.doesNotMatch(JSON.stringify(i.result??i.followed),/PRIVATE|VOICEVOX_BACKUP_THREADS|2\.0\.0/);
      if(mode==='busy')assert.match(JSON.stringify(i.result),/\/menu → 読み上げ/);
    }
  });
  test(`${kind} reports active work and protects the only in-flight confirmation from concurrent clicks`,async()=>{
    const entered=deferred(),gate=deferred();
    const f=await setup(kind,{start:async()=>{entered.resolve();return gate.promise;}});
    await f.act('confirm');const button=f.click('start'),job=f.c.handle(button);await entered.promise;
    const duplicate=event(button.customId);await f.c.handle(duplicate);assert.ok(duplicate.followed);assert.ok(!duplicate.result);
    const open=event();await f.c.open(open);assert.equal(f.c.sessions.sessions.get(f.s.id),f.s);
    gate.resolve(versionInfo());await job;assert.equal(f.starts().length,1);
  });
}
test('update confirmations do not silently switch to a new release or a different source',async()=>{
  for(const change of [{latest:{...latest,sha:other}},{current:{...current,sha:other}},{expired:true},{checking:true},{supported:false}]){
    const data=versionInfo(),f=await setup('updates',{data});Object.assign(data,change);
    const i=await f.act('confirm');assert.equal(f.s.confirm,false);assert.ok(controls(i.result).some(b=>b.custom_id.endsWith(':check')));
    await f.act('start');assert.equal(f.starts().length,0);
  }
});
test('only validated version links and allowlisted startup values can appear on the two screens',()=>{
  const s={id:'s',turn:3,data:versionInfo()},m=versionScreen(s);
  assert.match(JSON.stringify(m),/compare\/a{40}\.\.\.b{40}/);assert.match(JSON.stringify(m),/<t:700:T>/);
  const invalid={...s,data:{...s.data,phase:'failed',current:{sha:'PRIVATE_SHA',version:'PRIVATE_VERSION'},latest:{sha:'PRIVATE_LINK',version:'PRIVATE_VERSION'},error:'PRIVATE_TOKEN'}};
  const state=startingState();state.effective.VOICEVOX_BACKUP_THREADS='PRIVATE_THREADS';state.running.ASTRAL_BACKUP_TTS='PRIVATE_TTS';
  for(const screen of [versionScreen(invalid),restartScreen(invalid,{snapshot:()=>state})]){
    assert.doesNotMatch(JSON.stringify(screen),/PRIVATE|\/commit\/|\/compare\//);
    assert.deepEqual(screen.allowedMentions.parse,[]);
  }
  for(const screen of [versionScreen(s,'reading'),restartScreen(s,{snapshot:startingState},'reading')]){
    assert.match(JSON.stringify(screen),/読み上げ/);
    assert.ok(!controls(screen).some(b=>b.custom_id?.endsWith(':confirm')));
  }
});
