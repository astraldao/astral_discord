import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile,writeFile,readdir,stat} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {MessageFlags} from 'discord.js';
import {ShortcutStore,homeShortcuts,labelUnits,shortcutActions,fitHomeLabels} from '../src/shortcuts.js';
import {createShortcutEditor,shortcutScreen} from '../src/shortcut-ui.js';
import {mainMenuScreen,createMainMenu} from '../src/main-menu.js';
import {createAdminController,adminScreen} from '../src/admin.js';
import {interactionRoute} from '../src/interaction-routing.js';
const owner='100000000000000011',other='100000000000000012',config={lobbyId:'lobby',targetIds:['voice'],seconds:5,volume:30,voice:true,words:[]};
const ready=async()=>true;
async function fixture(t){
  const dir=await mkdtemp(join(tmpdir(),'astral-buttons-')),file=join(dir,'shortcuts.json');
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const store=await new ShortcutStore(file).load();return {dir,file,store};
}
const controls=m=>m.components.flatMap(r=>r.toJSON().components);
const find=(m,suffix)=>controls(m).find(b=>b.custom_id.endsWith(':'+suffix));
const id=(m,suffix)=>find(m,suffix).custom_id;
function event(customId,values,userId=owner,channelId='this-channel'){
  return {customId,values,user:{id:userId},channelId,message:{flags:{has:flag=>flag===MessageFlags.Ephemeral}},
    isChatInputCommand:()=>false,isButton:()=>!values,isStringSelectMenu:()=>!!values,isAnySelectMenu:()=>!!values,isModalSubmit:()=>false,
    async deferUpdate(){assert.ok(!this.deferred);this.deferred=true;},async editReply(m){this.result=m;},
  };
}
function compact(message){
  const items=controls(message);assert.equal(new Set(items.map(c=>c.custom_id)).size,items.length);
  assert.ok(message.components.length<=4);
  for(const row of message.components){
    const c=row.toJSON().components;assert.ok(c.length<=3);
    if(c[0].type===2)assert.ok(c.reduce((sum,v)=>sum+labelUnits(v.label),0)<=28);
    else{assert.equal(c.length,1);assert.ok(c[0].options.length<=25);assert.equal(new Set(c[0].options.map(o=>o.value)).size,c[0].options.length);}
  }
  assert.deepEqual(message.allowedMentions.parse,[]);assert.deepEqual(message.attachments,[]);
  assert.ok(items.filter(i=>i.style===1).length<=1);
}
test('no preferences file until an explicit save, scoped persistence, defensive copies and reset remove the last user entry',async t=>{
  const {store,file,dir}=await fixture(t);
  assert.deepEqual(await readdir(dir),[]);
  const draft=['game','profile'],saving=store.set(owner,'menu',draft,[],ready);draft[0]='stop';
  await Promise.all([saving,store.set(owner,'admin',['open-servers'],[],ready),store.set(other,'menu',['wallet'],[],ready)]);
  assert.equal((await stat(file)).mode&0o777,0o600);
  const restored=await new ShortcutStore(file).load();
  restored.get(owner,'menu').pop();assert.deepEqual(restored.get(owner,'menu'),['game','profile']);
  assert.deepEqual(restored.get(owner,'admin'),['open-servers']);assert.deepEqual(restored.get(other,'menu'),['wallet']);
  assert.deepEqual(restored.get(other,'admin'),[]);assert.deepEqual(await readdir(dir),['shortcuts.json']);
  await restored.set(owner,'menu',[],['game','profile'],ready);await restored.set(owner,'admin',[],['open-servers'],ready);
  assert.ok(!(await readFile(file,'utf8')).includes(owner));assert.deepEqual(restored.get(other,'menu'),['wallet']);
});
test('save queue rejects conflicting stale layouts and loss of permission at either check, cleans up prepared writes',async t=>{
  const {store,file,dir}=await fixture(t);
  const a=store.set(owner,'menu',['game'],[],ready),b=store.set(owner,'menu',['profile'],[],ready);
  await a;await assert.rejects(b,/変更/);
  const before=await readFile(file);
  for(const i of [1,2]){
    let n=0;
    await assert.rejects(store.set(owner,'menu',['read'],['game'],async()=>{if(++n===i)throw Error('lost');}));
    assert.equal(n,i);assert.deepEqual(store.get(owner,'menu'),['game']);
    assert.deepEqual(await readFile(file),before);assert.deepEqual(await readdir(dir),['shortcuts.json']);
  }
  await store.set(owner,'menu',['calendar'],['game'],ready);assert.deepEqual(store.get(owner,'menu'),['calendar']);
});
test('stop, settings writes, arbitrary IDs, invalid users, duplicate slots, too many slots and malformed on-disk records are rejected',async t=>{
  const {store,file}=await fixture(t);
  for(const [scope,items] of [['menu',['stop']],['menu',['read','read']],['admin',['save']],['admin',['install-panel']],['admin',['read']],['constructor',[]],['menu',['game','wallet','profile','read']],['menu',['__proto__']],['menu','vc']]){
    await assert.rejects(store.set(owner,scope,items,[],ready));
  }
  await assert.rejects(store.set('hello','menu',['game'],[],ready));
  await assert.rejects(store.set(owner,'menu',['game'],[]));
  const valid={userId:owner,menu:['wallet'],admin:[]};
  for(const items of [[valid,valid],[{...valid,menu:['read','stop']}],[{...valid,admin:['__proto__']}],[{...valid,userId:'bad'}],Array(2001).fill(valid)]){
    const content=JSON.stringify({version:1,items});
    await writeFile(file,content);await assert.rejects(new ShortcutStore(file).load(),/確認/);assert.equal(await readFile(file,'utf8'),content);
  }
  for(const text of ['BROKEN_PRIVATE_DATA',' '.repeat(512*1024+1)]){
    await writeFile(file,text);await assert.rejects(new ShortcutStore(file).load(),e=>!e.message.includes('PRIVATE'));
  }
});
test('all personal and admin top-row combinations fit the phone label budget and keep full names in the picker',()=>{
  for(const [scope,actions] of Object.entries(shortcutActions)){
    for(const a of actions)for(const b of actions)for(const c of actions){
      if(new Set([a,b,c]).size!==3)continue;
      const names=fitHomeLabels([a.label,b.label,c.label]);
      assert.equal(new Set(names).size,3);assert.ok(names.reduce((n,v)=>n+labelUnits(v),0)<=28,names.join(','));
    }
    const pins=scope==='menu'?['profile','wallet','read']:['open-servers','open-restart','open-updates'];
    const display=scope==='menu'?mainMenuScreen({admin:true,recent:['game','vc','read'],pins,capabilities:{readingOwned:true,readingEnabled:true}}):{...adminScreen({id:'key',view:'home'},config,undefined,'',{pins}),attachments:[]};
    assert.deepEqual(display.components[0].toJSON().components.map(c=>c.custom_id.split(':').at(-1)),pins);
    compact(display);
    const editor=shortcutScreen(scope,{id:'a'.repeat(16),turn:3,draft:pins,original:[],standard:[]});compact(editor);
    assert.ok(controls(editor)[0].options.every(item=>item.value==='remove'||actions.some(a=>a.value===item.value&&a.label===item.label)));
  }
  assert.deepEqual(homeShortcuts('menu',['stop']),['vc','calendar']);
  assert.deepEqual(homeShortcuts('admin',['save'],{setup:true}),['nav-vc','open-updates','diagnose']);
});
test('slot changes are private and reversible and do not launch features or change server settings in either controller',async t=>{
  const {store}=await fixture(t),calls=[],unexpected=()=>calls.push(true);
  const menu=createMainMenu({shortcuts:store,access:async()=>({admin:true}),openGame:unexpected,openRead:unexpected}),
    admin=createAdminController({shortcuts:store,access:ready,guild:{},settings:{get:()=>config,update:unexpected},changed:unexpected,openServers:unexpected,openRestart:unexpected});
  for(const [scope,controller,value,previous] of [['menu',menu,'game','calendar'],['admin',admin,'open-servers','open-updates']]){
    async function run(id,values){
      const i=event(id,values);assert.equal(interactionRoute(i)?.target,scope);
      await controller.handle(i);assert.ok(i.deferred);compact(i.result);assert.ok(!JSON.stringify(i.result).includes(owner));
      return i.result;
    }
    const first=await run(scope+':open'),start=await run(id(first,'buttons'));
    assert.equal(find(start,'save').disabled,true);
    const edit=await run(id(start,'slot0'),[value]);assert.match(JSON.stringify(edit),/未保存/);
    assert.deepEqual(store.get(owner,scope),[]);
    const swapped=await run(id(edit,'slot0'),[previous]);
    const shorter=scope==='admin'?await run(id(swapped,'slot2'),['remove']):swapped;
    const done=await run(id(shorter,'save'));
    assert.deepEqual(store.get(owner,scope),[previous,value]);assert.match(JSON.stringify(done),/保存しました/);
    const again=await run(id(done,'buttons')),reset=await run(id(again,'default'));
    const cancel=await run(id(reset,'back'));assert.deepEqual(store.get(owner,scope),[previous,value]);
    const resetAgain=await run(id(await run(id(cancel,'buttons')),'default'));
    await run(id(resetAgain,'save'));assert.deepEqual(store.get(owner,scope),[]);
  }
  assert.deepEqual(calls,[]);
});
test('revision, owner, channel, expiration and live access protect the personal layout without a stale save',async t=>{
  const {store}=await fixture(t);let now=50,ok=true;
  const editor=createShortcutEditor({scope:'menu',store,now:()=>now,access:async()=>ok});
  const start=()=>editor.handle(event('menu:buttons'));
  const first=await start(),next=await editor.handle(event(id(first,'slot1'),['profile']));
  for(const e of [event(id(first,'save')),event(id(next,'save'),undefined,other),event(id(next,'save'),undefined,owner,'there'),event(id(next,'slot2'),['stop']),event(id(next,'slot1'),['vc','wallet'])]){
    const r=await editor.handle(e);assert.ok(!r.home);assert.doesNotMatch(JSON.stringify(r),/自分の読み方/);
  }
  now+=600000;await editor.handle(event(id(next,'save')));assert.deepEqual(store.get(owner,'menu'),[]);
  const added=await editor.handle(event(id(await start(),'slot2'),['game']));
  ok=false;const failure=await editor.handle(event(id(added,'save')));assert.match(JSON.stringify(failure),/保存できません/);
  assert.deepEqual(store.get(owner,'menu'),[]);
});
