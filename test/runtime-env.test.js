import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile,writeFile,stat,readdir,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {RuntimeEnvStore} from '../src/runtime-env.js';
import {createRuntimeEnvController,runtimeEnvScreen} from '../src/runtime-env-ui.js';
async function fixture(t){const dir=await mkdtemp(join(tmpdir(),'astral-runtime-'));t.after(()=>rm(dir,{recursive:true,force:true}));const file=join(dir,'runtime-env.json'),store=await new RuntimeEnvStore(file,{base:{ASTRAL_BACKUP_TTS:'0',VOICEVOX_BACKUP_THREADS:'2',DISCORD_TOKEN:'NEVER_DISPLAY'}}).load();return {dir,file,store};}
function i(customId,extra={}){return {customId,user:{id:'owner'},channelId:'channel',message:{flags:{has:()=>true}},async deferUpdate(){this.deferred=true;},async deferReply(){this.deferred=true;},async reply(m){this.result=m;},async editReply(m){this.result=m;},async showModal(m){this.modal=m;},...extra};}
test('only named non-secret values persist privately and apply on a later startup',async t=>{
  const f=await fixture(t),before=f.store.snapshot();assert.ok(!JSON.stringify(before).includes('NEVER_DISPLAY'));
  await f.store.save('ASTRAL_BACKUP_TTS','1',before.revision);assert.equal(f.store.snapshot().running.ASTRAL_BACKUP_TTS,'0');assert.equal(f.store.snapshot().effective.ASTRAL_BACKUP_TTS,'1');assert.equal(f.store.snapshot().pending,true);assert.equal((await stat(f.file)).mode&0o777,0o600);
  const next=await new RuntimeEnvStore(f.file,{base:{DISCORD_TOKEN:'NEVER_DISPLAY'}}).load(),env={DISCORD_TOKEN:'unchanged',GUILD_ID:'unchanged'};next.apply(env);assert.equal(env.ASTRAL_BACKUP_TTS,'1');assert.equal(env.VOICEVOX_BACKUP_THREADS,'2');assert.equal(env.DISCORD_TOKEN,'unchanged');assert.equal(env.GUILD_ID,'unchanged');assert.equal(next.snapshot().pending,false);
  assert.ok(!String(await readFile(f.file)).includes('TOKEN'));await f.store.save('ASTRAL_BACKUP_TTS',null,f.store.snapshot().revision);assert.equal(f.store.snapshot().effective.ASTRAL_BACKUP_TTS,'0');
});
test('arbitrary variables, injected values, stale changes and permission loss cannot write',async t=>{
  const f=await fixture(t),rev=f.store.snapshot().revision;
  for(const [key,value] of [['DISCORD_TOKEN','NEVER_DISPLAY'],['GUILD_ID','123'],['VOICEVOX_PYTHON','/tmp/evil'],['ASTRAL_BACKUP_TTS','1\nSECRET=bad'],['VOICEVOX_BACKUP_THREADS','8']])await assert.rejects(f.store.save(key,value,rev));
  let checks=0;await assert.rejects(f.store.save('ASTRAL_BACKUP_TTS','1',rev,async()=>{if(++checks===2)throw new Error('revoked');}));assert.equal(f.store.snapshot().revision,rev);
  const first=f.store.save('ASTRAL_BACKUP_TTS','1',rev),second=f.store.save('VOICEVOX_BACKUP_THREADS','4',rev);await first;await assert.rejects(second,/別の操作/);assert.equal(f.store.snapshot().effective.VOICEVOX_BACKUP_THREADS,'2');
});
test('persisted unknown keys and corrupt files never enter the process environment',async t=>{
  const f=await fixture(t);
  for(const data of [{version:1,values:{DISCORD_TOKEN:'NEVER_DISPLAY'}},{version:1,values:{ASTRAL_BACKUP_TTS:'bad'}},{version:2,values:{}},{version:1,values:{},extra:'bad'}]){await writeFile(f.file,JSON.stringify(data));await assert.rejects(new RuntimeEnvStore(f.file).load(),/確認できません/);}
  await writeFile(f.file,'x'.repeat(16385));await assert.rejects(new RuntimeEnvStore(f.file).load());
});

const tts='ASTRAL_BACKUP_TTS',threads='VOICEVOX_BACKUP_THREADS';
const all=m=>JSON.stringify(m);
const controls=m=>m.components.flatMap(row=>row.toJSON().components);
async function panel(t,options={}){
  const f=options.store?{store:options.store}:await fixture(t),c=createRuntimeEnvController({store:f.store,access:async()=>true,limit:()=>1,...options}),open=i();
  await c.open(open);
  const s=[...c.sessions.sessions.values()][0],click=(action,extra)=>i(`runtime:${s.id}:${s.turn}:${action}`,extra);
  const act=async(action,extra)=>{const e=click(action,extra);await c.handle(e);return e;};
  return {...f,c,s,open,act,click,choose:(key,value)=>act(`choose:${key}`,{values:[value]})};
}
test('the two allowlisted settings can be reviewed and saved together with early acknowledgement',async t=>{
  let allowed=true;const f=await panel(t,{access:async event=>{assert.equal(event.deferred,true);return allowed;}});
  assert.equal(controls(f.open.result).filter(c=>c.type===3).length,2);
  const first=await f.choose(tts,'1'),second=await f.choose(threads,'4');
  assert.ok(!first.modal);assert.match(all(first.result),/Message Content Intent/);
  assert.match(all(second.result),/2項目を変更/);assert.match(all(second.result),/実行見込み \*\*1スレッド/);
  assert.deepEqual(f.s.stage.changes,{[tts]:'1',[threads]:'4'});assert.deepEqual(f.store.snapshot().values,{});
  allowed=false;const denied=await f.act('save');assert.deepEqual(f.store.snapshot().values,{});assert.doesNotMatch(all(denied.result),/ASTRAL_BACKUP_TTS/);
  allowed=true;const saved=await f.act('save');
  assert.equal(f.store.snapshot().pending,true);assert.equal(f.store.snapshot().running[tts],'0');
  assert.deepEqual(JSON.parse(await readFile(f.file)),{version:1,values:{[tts]:'1',[threads]:'4'}});
  assert.ok(controls(saved.result).some(c=>c.custom_id==='restart:open'));
  for(const m of [f.open.result,first.result,second.result,saved.result,runtimeEnvScreen(f.s,f.store)]){
    assert.doesNotMatch(all(m),/NEVER_DISPLAY|DISCORD_TOKEN/);assert.ok(m.components.length<=4);
    assert.deepEqual(m.allowedMentions.parse,[]);assert.deepEqual(m.attachments,[]);
    for(const row of m.components)assert.ok(row.toJSON().components.length<=2);
  }
});
test('owner, source channel, exact choice, active revision and original expiry are required',async t=>{
  const f=await panel(t);
  for(const [key,extra] of [[tts,{user:{id:'other'},values:['1']}],[tts,{channelId:'other',values:['1']}],[tts,{values:['1','0']}],[threads,{values:['9']}],['DISCORD_TOKEN',{values:['1']}],['__proto__',{values:['1']}],[tts,{values:['1\nSECRET=bad']}]])await f.act(`choose:${key}`,extra);
  assert.equal(f.s.stage,null);
  const stale=f.click(`choose:${tts}`,{values:['1']});await f.choose(threads,'3');
  await f.c.handle(stale);assert.deepEqual(f.s.stage.changes,{[threads]:'3'});
  await f.act('submit:old',{fields:{getTextInputValue:()=>assert.fail('obsolete modal read')}});
  await f.act('save:extra');assert.deepEqual(f.store.snapshot().values,{});
  f.s.expires=0;await f.act('save');assert.deepEqual(f.store.snapshot().values,{});
});

test('removing a draft and restoring the startup source keep unrelated settings and require explicit review',async t=>{
  const base={[tts]:'1',[threads]:'3',DISCORD_TOKEN:'DO_NOT_USE'};
  const storage=await fixture(t);await storage.store.save(threads,'2','{}');
  const store=await new RuntimeEnvStore(storage.file,{base}).load();
  const f=await panel(t,{store});
  await f.choose(tts,'0');await f.choose(threads,'auto');assert.deepEqual(f.s.stage.changes,{[tts]:'0',[threads]:null});
  const review=await f.choose(threads,'2');assert.deepEqual(f.s.stage.changes,{[tts]:'0'});assert.match(all(review.result),/OFFでも.*許可を確認できれば.*スレッド同期は使えます/);
  await f.choose(tts,'auto');assert.equal(f.s.stage,null);await f.act('save');assert.deepEqual(store.snapshot().values,{[threads]:'2'});
  await f.choose(threads,'auto');await f.choose(tts,'0');await f.act('save');
  assert.deepEqual(store.snapshot().values,{[tts]:'0'});assert.deepEqual(store.snapshot().effective,{[tts]:'0',[threads]:'3'});
  const restore=await f.act('restore');assert.ok(f.s.stage.undo);assert.equal(controls(restore.result).length,2);
  await f.choose(threads,'4');assert.deepEqual(f.s.stage.changes,{[tts]:null,[threads]:'2'});assert.equal(store.snapshot().pending,true);
  await f.act('cancel');assert.equal(store.snapshot().pending,true);
  await f.act('restore');const result=await f.act('save');
  assert.equal(store.snapshot().pending,false);assert.equal(store.snapshot().changed,false);assert.deepEqual(store.snapshot().values,{[threads]:'2'});
  assert.doesNotMatch(all(result.result),/DO_NOT_USE|restart:open|:restore/);
  assert.deepEqual(JSON.parse(await readFile(storage.file)).values,{[threads]:'2'});
});
test('switching the source alone does not require restart, can be undone and never creates a no-op file',async t=>{
  const f=await panel(t);
  await f.choose(threads,'auto');assert.equal(f.s.stage,null);assert.deepEqual(await readdir(f.dir),[]);
  await f.store.saveChanges({[threads]:null},'{}');assert.deepEqual(await readdir(f.dir),[]);
  const stage=await f.choose(threads,'2');assert.match(all(stage.result),/稼働中の値は変わりません/);
  const result=await f.act('save');assert.equal(f.store.snapshot().pending,false);assert.equal(f.store.snapshot().changed,true);
  assert.ok(!controls(result.result).some(c=>c.custom_id==='restart:open'));
  await f.act('restore');await f.act('save');assert.deepEqual(f.store.snapshot().values,{});
});
test('two administrators cannot overwrite each other from a stale preview or a stale picker',async t=>{
  const f=await panel(t);await f.choose(tts,'1');
  const other=await panel(t,{store:f.store});await other.choose(threads,'3');await other.act('save');
  const old=await f.act('save');assert.match(all(old.result),/保存内容が変わりました/);
  const ignored=await f.choose(threads,'4');assert.match(all(ignored.result),/保存内容が変わりました/);
  assert.deepEqual(f.store.snapshot().values,{[threads]:'3'});
  await f.act('refresh');await f.choose(tts,'1');await f.act('save');
  assert.deepEqual(f.store.snapshot().values,{[threads]:'3',[tts]:'1'});
});
test('a replacement, expiry, revoked access or shutdown at final rename aborts both settings and removes the temp file',async t=>{
  for(const failure of ['revoke','expire','replace','turn','stage','shutdown','exception']){
    let calls=0,running=true;
    const f=await panel(t,{active:()=>running,access:async i=>{
      if(i.customId?.endsWith(':save')&&++calls===3){
        if(failure==='revoke')return false;
        if(failure==='expire')f.s.expires=0;
        if(failure==='replace')f.c.sessions.sessions.delete(f.s.id);
        if(failure==='turn')f.s.turn++;
        if(failure==='stage')f.s.stage={...f.s.stage};
        if(failure==='shutdown')running=false;
        if(failure==='exception')throw new Error('PRIVATE_PATH');
      }
      return true;
    }});
    await f.choose(tts,'1');await f.choose(threads,'3');
    const i=await f.act('save');assert.equal(calls,3,failure);assert.deepEqual(f.store.snapshot().values,{},failure);
    assert.deepEqual(await readdir(f.dir),[],failure);assert.doesNotMatch(all(i.result),/PRIVATE_PATH|NEVER_DISPLAY/);
  }
});
test('disk conflicts, corrupted files and symbolic links are rejected without exposing paths',async t=>{
  const f=await panel(t);await f.choose(threads,'4');
  const external=JSON.stringify({version:1,values:{[tts]:'1'}});await writeFile(f.file,external);
  const conflict=await f.act('save');assert.match(all(conflict.result),/外部で変更/);assert.equal(await readFile(f.file,'utf8'),external);
  const link=join(f.dir,'link.json');await symlink(f.file,link);
  await assert.rejects(new RuntimeEnvStore(link).load(),/確認できません/);
  await writeFile(f.file,'PRIVATE_FILE');const broken=await f.act('save');assert.doesNotMatch(all(broken.result),/PRIVATE_FILE|runtime-env\.json|\/tmp\//);
  assert.deepEqual((await readdir(f.dir)).sort(),['link.json','runtime-env.json']);
});
test('a queued request snapshots input and a failure to display success cannot replay the write',async t=>{
  const f=await panel(t),changes={[tts]:'1'};
  const task=f.store.saveChanges(changes,'{}');changes[threads]='3';changes.DISCORD_TOKEN='NEVER_DISPLAY';
  await task;assert.deepEqual(f.store.snapshot().values,{[tts]:'1'});await f.act('refresh');
  for(const values of [{[tts]:'1',[threads]:'5'},JSON.parse('{"__proto__":"bad"}'),null,{[tts]:undefined}])await assert.rejects(f.store.saveChanges(values,f.store.snapshot().revision));
  assert.deepEqual(f.store.snapshot().values,{[tts]:'1'});
  await f.choose(threads,'4');
  let displays=0;const send=f.click('save',{async editReply(m){if(++displays===1)throw new Error('PRIVATE_DISCORD');this.result=m;}});
  await f.c.handle(send);assert.match(all(send.result),/設定は保存されました/);assert.ok(!all(send.result).includes('PRIVATE_DISCORD'));
  assert.equal(f.s.stage,null);assert.deepEqual(f.store.snapshot().values,{[tts]:'1',[threads]:'4'});
  await f.c.handle(i(send.customId));assert.equal(displays,2);assert.deepEqual(f.store.snapshot().values,{[tts]:'1',[threads]:'4'});
});

test('the admin ENV view only reports effective OpenAI availability, not credentials or messages',async t=>{
  let configured=false;
  const f=await panel(t,{scenarioApi:()=>({configured,online:configured,content:configured,secret:'PRIVATE_FROM_ENV'})});
  assert.match(all(f.open.result),/未設定.*DBで対話/);assert.match(all(f.open.result),/メンション/);
  configured=true;
  const result=await f.act('refresh');assert.match(all(result.result),/設定あり/);
  assert.match(all(result.result),/OPENAI_API_KEY/);assert.match(all(result.result),/通常の投稿/);
  assert.doesNotMatch(all(result.result)+all(f.s),/PRIVATE_FROM_ENV/);
  await assert.rejects(f.store.save('OPENAI_API_KEY','PRIVATE_FROM_ENV','{}'));
  assert.deepEqual(f.store.snapshot().values,{});
});
