import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as tick} from 'node:timers/promises';
import {ApplicationCommand,ApplicationCommandType,Client,MessageFlags} from 'discord.js';
import {createStartup,createPanelStartup,safeStartup,startupLine} from '../src/startup.js';
import {registerCommands,commands} from '../src/commands.js';
import {updateProfileVersion} from '../src/resource-presence.js';
import {diagnosticsScreen,createDiagnostics} from '../src/diagnostics.js';

const A='100000000000000001',B='100000000000000002',C='100000000000000003';
function fixture({registered=()=>[A,B],beforeLoad=()=>{},refresh=()=>{}}={}){
  const events=[],issues=[];
  const boot=createStartup({primary:A,registered,
    async load(id){
      events.push(['load',id]);await beforeLoad(id);
      return {activate(){events.push(['active',id]);},async refresh(){events.push(['refresh',id]);await refresh(id);},
        interaction(){events.push(['click',id]);},freeze(){events.push(['freeze',id]);},async drain(){events.push(['drain',id]);}};
    },
    begin(background){background('profile',()=>events.push(['profile']));background('network',()=>events.push(['network']));},
    onIssue:kind=>issues.push(kind),
  });
  return {boot,events,issues};
}
function interaction(guildId,overrides={}){
 const replies=[];
 return {guildId,replies,isRepliable:()=>true,reply:async m=>replies.push(m),respond:async m=>replies.push(m),...overrides};
}
test('the primary does not wait for a sub guild or panel edit, and activation is idempotent',async()=>{
  const sub=Promise.withResolvers(),edit=Promise.withResolvers();
  const {boot,events}=fixture({beforeLoad:id=>id===B?sub.promise:null,refresh:id=>id===A?edit.promise:null});
  assert.equal(boot.activate(),false);assert.equal(await boot.prepare(),true);
  assert.equal(boot.ready(),false);assert.deepEqual(events,[['load',A]]);
  assert.equal(boot.activate(),true);assert.equal(boot.activate(),false);
  await tick();assert.equal(boot.ready(),true);assert.equal(boot.busy,true);
  await boot.interact(interaction(A));assert.deepEqual(events.at(-1),['click',A]);
  const waiting=interaction(B);await boot.interact(waiting);assert.match(JSON.stringify(waiting.replies),/起動しています/);
  const later=boot.ensure(B);assert.equal(later,boot.ensure(B));sub.resolve();await later;await tick();
  await boot.interact(interaction(B));assert.deepEqual(events.at(-1),['click',B]);
  for(const kind of ['load','active','refresh'])assert.deepEqual(events.filter(([k])=>k===kind),[[kind,A],[kind,B]]);
  for(const kind of ['profile','network'])assert.equal(events.filter(([k])=>k===kind).length,1);
  edit.resolve();await tick();assert.equal(boot.busy,false);
  boot.freeze();await boot.drain();
});
test('before activation only registered guilds receive private guidance or empty completion, never an operation',async()=>{
  const {boot,events}=fixture();
  const startup=interaction(A);await boot.interact(startup);
  assert.equal(startup.replies[0].flags,MessageFlags.Ephemeral);
  assert.match(JSON.stringify(startup.replies),/操作を実行していません/);
  const autocomplete=interaction(B,{isAutocomplete:()=>true});await boot.interact(autocomplete);
  assert.deepEqual(autocomplete.replies,[[]]);
  for(const i of [interaction(null),interaction(C),interaction(A,{deferred:true}),interaction(A,{responded:true}),interaction(B,{replied:true}),interaction(B,{isRepliable:()=>false})]){
    await boot.interact(i);assert.equal(i.replies.length,0);
  }
  let count=0;await boot.interact(interaction(A,{reply:async()=>{count++;throw Object.assign(new Error('secret'),{code:10062});}}));
  assert.equal(count,1);await assert.rejects(boot.ensure(C));assert.deepEqual(events,[]);
  await boot.prepare();boot.freeze();assert.equal(boot.activate(),false);const after=interaction(A);
  await boot.interact(after);await boot.drain();assert.equal(after.replies.length,0);
  assert.deepEqual(events,[['load',A],['freeze',A],['drain',A]]);
});
test('failed main initialization cannot declare readiness and failed sub initialization stays isolated and retryable',async()=>{
  const failed=fixture({beforeLoad:()=>{throw Error('private key');}}).boot;
  await assert.rejects(failed.prepare());assert.equal(failed.ready(),false);assert.equal(failed.activate(),false);
  let blocked=true;
  const {boot,issues,events}=fixture({beforeLoad:id=>{if(id===B&&blocked)throw Error('private key');},refresh:id=>{if(id===A)throw Error('personal text');}});
  await boot.prepare();boot.activate();await tick();
  assert.equal(boot.busy,false);assert.deepEqual(issues.sort(),['panels','sub']);
  const m=interaction(B);await boot.interact(m);assert.match(JSON.stringify(m.replies),/サーバー連携/);assert.doesNotMatch(JSON.stringify(m.replies),/private|personal/);
  await boot.interact(interaction(A));assert.deepEqual(events.at(-1),['click',A]);
  blocked=false;await boot.ensure(B);await boot.interact(interaction(B));assert.deepEqual(events.at(-1),['click',B]);
  boot.freeze();await boot.drain();
});
test('freeze rejects a late guild and cancels queued work before it can edit or handle a command',async()=>{
  const sub=Promise.withResolvers();
  const {boot,events}=fixture({beforeLoad:id=>id===B?sub.promise:null});
  await boot.prepare();boot.activate();await tick();
  const opening=boot.ensure(B);
  boot.freeze();boot.freeze();const end=boot.drain();sub.resolve();await assert.rejects(opening);await end;
  assert.equal(boot.busy,false);assert.equal(boot.ready(),false);
  assert.deepEqual(events.filter(([,id])=>id===B),[['load',B],['freeze',B],['drain',B]]);
  assert.equal(events.filter(([k,id])=>id===A&&k==='freeze').length,1);
  const other=fixture();await other.boot.prepare();other.boot.activate();other.boot.freeze();await other.boot.drain();
  assert.deepEqual(other.events,[['load',A],['active',A],['freeze',A],['drain',A]]);
});
test('a removed or newly registered guild is checked again after async setup',async()=>{
  let ids=[A];const load=Promise.withResolvers(),{boot,events}=fixture({registered:()=>ids,beforeLoad:id=>id===B?load.promise:null});
  await boot.prepare();boot.activate();await tick();assert.ok(!events.some(([,id])=>id===B));
  ids=[A,B];const opening=boot.ensure(B);await tick();ids=[A];load.resolve();
  await assert.rejects(opening);
  assert.deepEqual(events.filter(([,id])=>id===B),[['load',B],['freeze',B],['drain',B]]);
  boot.freeze();await boot.drain();
});
test('panel checks stay serial, continue after an unrelated failure and expose only bounded timing and categories',async()=>{
  let time=864;const calls=[];
  const checker=createPanelStartup({now:()=>time,
    lobby(){calls.push('lobby');time+=10;throw new Error('secret');},
    async schedule(){calls.push('schedule');time+=40;return {updated:2,failed:1,secret:'secret'};},
    characters(){calls.push('characters');time+=6;},
  });
  assert.equal(checker.snapshot(),null);await checker.refresh();assert.deepEqual(calls,[]);
  checker.activate();assert.match(startupLine(checker.snapshot()),/確認中/);
  const check=checker.refresh();assert.equal(checker.refresh(),check);await assert.rejects(check,/パネル/);
  assert.deepEqual(calls,['lobby','schedule','characters']);
  assert.deepEqual(checker.snapshot(),{readyMs:864,state:'complete',issues:['lobby','schedule'],panelMs:56});
  const data=checker.snapshot();data.issues.push('secret');assert.equal(safeStartup(data),null);
  assert.match(startupLine(checker.snapshot()),/入室・予定表/);
  for(const v of [{readyMs:'42'},{state:'secret'},{issues:['constructor']},{issues:['bad']},{panelMs:-1},{panelMs:Infinity}]){
    assert.equal(safeStartup({...checker.snapshot(),...v}),null);
  }
  const diagnose=createDiagnostics({settings:{get:()=>({targetIds:[]})},guild:{channels:{fetch:async()=>new Map()},members:{fetchMe:async()=>({})}},
    startup:()=>({...checker.snapshot(),error:'secret'}),version:'8.4.0',pendingCount:()=>0,capacity:()=>({}),components:()=>({})});
  const d=await diagnose();assert.deepEqual(d.boot,checker.snapshot());assert.doesNotMatch(JSON.stringify(d),/secret/);
  assert.match(JSON.stringify(diagnosticsScreen({id:'x',diagnostics:d,diagnosticTab:'capacity'})),/864ms/);
  assert.match(JSON.stringify(diagnosticsScreen({id:'x',diagnostics:d})),/起動時のパネル確認に失敗/);
});
test('panel and profile refresh do not issue more writes after shutdown',async()=>{
  let calls=0;
  const checker=createPanelStartup({lobby(){calls++;checker.stop();},schedule(){calls++;},characters(){calls++;}});
  checker.activate();await checker.refresh();assert.equal(calls,1);
  const changed=await updateProfileVersion({fetch:async()=>({description:'1'}),edit:async()=>calls++},'8.4.0',()=>false);
  assert.equal(changed,false);assert.equal(calls,1);
});
test('the actual Discord SDK skips matching slash commands and updates changed permission and option definitions only',async t=>{
  const client=new Client({intents:[]});t.after(()=>client.destroy());
  const build=(cmd,index)=>new ApplicationCommand(client,{id:String(BigInt(A)+BigInt(index)),application_id:B,guild_id:C,version:C,nsfw:false,...cmd});
  const wanted=commands().map(c=>JSON.parse(JSON.stringify(c.toJSON())));
  for(const [target,modify] of [[null,()=>{}],[1,c=>delete c.default_member_permissions],[0,c=>c.options[0].max_length=90],[0,c=>c.options[0].autocomplete=false],[1,c=>c.nsfw=true],[1,c=>c.description='以前の説明']]){
    const defs=structuredClone(wanted);if(target!==null)modify(defs[target]);
    const old=[...defs.map(build),{name:'vc',type:ApplicationCommandType.Message,delete:()=>assert.fail('context menu')},{name:'read',type:ApplicationCommandType.ChatInput,delete:()=>{events.push('delete');}}];
    const events=[];
    const result=await registerCommands({commands:{fetch:async()=>old,create:async c=>events.push(c.name)}});
    assert.deepEqual(result,{changed:target===null?0:1,retired:1});
    assert.deepEqual(events,target===null?['delete']:[wanted[target].name,'delete']);
  }
});
