import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,readdir,rm,stat,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {MessageFlags,PermissionFlagsBits as P} from 'discord.js';
import {SettingsStore} from '../src/settings.js';
import {createAdminController,adminScreen,changeSettings} from '../src/admin.js';
import {entryAffected,targetSelection} from '../src/admin-settings.js';

const id=n=>String(100000000000000000n+BigInt(n));
const owner=id(10),guildId=id(11),channelId=id(12),lobby=id(1),room=id(2);
const standard=()=>({version:1,lobbyId:lobby,targetIds:[room],seconds:5,voice:true,enforce:true,panel:null,volume:30,words:[],densukeEmail:'secret@example.com'});
const find=(message,action)=>{
  const items=message.components.flatMap(r=>r.toJSON().components);
  return items.find(c=>c.custom_id?.split(':')[2]===action)??items.find(c=>c.options?.some(o=>o.value===action));
};
const body=i=>i.result.embeds[0].toJSON().description;
async function fixture(t,custom={}){
  const dir=await mkdtemp(join(tmpdir(),'admin-guard-')),path=join(dir,'settings.json');
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const settings=new SettingsStore(path,{...standard(),...custom});
  await settings.update(()=>{});
  const effects=[],pending=new Map(),rejected=new Set(),targets=new Map();
  let writes=0,fetches=0,lookups=0,held=false,allowed=true;
  const update=settings.update.bind(settings);
  settings.update=(...args)=>update(...args).then(r=>{writes++;return r;});
  const guild={id:guildId,members:{async fetchMe(o){assert.equal(o.force,true);fetches++;return {id:id(20)};}},
    channels:{cache:targets,async fetch(key,o){lookups++;if(key)assert.equal(o.force,true);return key?targets.get(key):targets;}}};
  for(let n=1;n<=130;n++)targets.set(id(n),{id:id(n),type:2,guildId,name:n===4||n===3?'同名':`部屋${n}`,
    permissionsFor:()=>({has:bits=>!rejected.has(id(n))&&bits.includes(P.ViewChannel)&&bits.includes(P.Connect)&&bits.includes(P.MoveMembers)&&bits.includes(P.SendMessages)&&bits.includes(P.EmbedLinks)})});
  const controller=createAdminController({settings,guild,access:async()=>allowed,
    pendingTickets:stage=>[...pending].filter(([,channel])=>entryAffected(stage,channel)).map(([ticket])=>ticket),
    blockEntries(){assert.equal(held,false);held=true;return ()=>{held=false;};},
    changed(stage){assert.equal(held,true);effects.push(stage.action);},refreshPanel:async()=>effects.push('panel')});
  const s=controller.sessions.create(owner);s.originChannelId=channelId;
  async function send(customId,extra={}){
    const i={user:{id:owner},channelId,customId,isChatInputCommand:()=>false,isModalSubmit:()=>customId.includes(':submit-'),
      isButton:()=>!extra.values,message:{flags:{has:bit=>bit===MessageFlags.Ephemeral}},
      async deferUpdate(){this.deferred=true;},async deferReply(){this.deferred=true;},
      async showModal(modal){assert.ok(!this.deferred);this.modal=modal.toJSON();this.replied=true;},
      async reply(m){this.result=m;this.replied=true;},async editReply(m){this.result=m;},...extra};
    await controller.handle(i);
    assert.doesNotMatch(JSON.stringify(i.result??i.modal),/secret@example|internal fault/);
    return i;
  }
  const open=action=>send(`admin:${s.id}:${action}`);
  const click=(view,action,values)=>{
    const c=find(view.result,action);assert.ok(c,`missing ${action}`);
    if(c.options?.some(o=>o.value===action))values=[action];
    return send(c.custom_id,values?{values}:{});
  };
  const submit=(form,value)=>send(form.modal.custom_id,{fields:{getTextInputValue:key=>typeof value==='object'?value[key]:value}});
  return {dir,path,settings,guild,effects,pending,rejected,targets,s,send,open,click,submit,allow:v=>allowed=v,
    state:()=>({writes,fetches,lookups,held}),saved:async()=>JSON.parse(await readFile(path,'utf8'))};
}
test('ten additions use one server lookup per check, persist atomically and preserve the order, reservations and fixed address',async t=>{
  const f=await fixture(t);f.pending.set('before',room);
  const start=await f.open('pick-add'),list=Array.from({length:10},(_,i)=>id(i+3));
  assert.equal(find(start.result,'add').max_values,10);
  const preview=await f.click(start,'add',list);
  assert.match(body(preview),/1件 → 11件/);assert.match(body(preview),/取り消される入室予約はありません/);
  assert.equal(f.state().writes,0);assert.equal(f.state().lookups,1);
  const saved=await f.click(preview,'save');assert.match(body(saved),/設定を保存/);
  assert.deepEqual((await f.saved()).targetIds,[room,...list]);assert.equal((await f.saved()).densukeEmail,'secret@example.com');
  assert.deepEqual(f.state(),{writes:1,fetches:3,lookups:3,held:false});assert.deepEqual(f.effects,[]);
  await f.click(preview,'save');assert.equal(f.state().writes,1);
});
test('late revocation of one VC in a batch prevents every addition and cleans up the prepared save',async t=>{
  const f=await fixture(t),preview=await f.click(await f.open('pick-add'),'add',[id(3),id(4)]);
  const fetch=f.guild.channels.fetch;
  f.guild.channels.fetch=async(...args)=>{if(f.state().lookups===2)f.rejected.add(id(4));return fetch(...args);};
  await f.click(preview,'save');
  assert.equal(f.state().lookups,3);assert.equal(f.state().writes,0);
  assert.deepEqual((await f.saved()).targetIds,[room]);assert.deepEqual(f.settings.get().targetIds,[room]);
  assert.deepEqual(await readdir(f.dir),['settings.json']);assert.equal(f.state().held,false);
});
test('only ordinary voice channels in this guild with the exact returned ID and current bot permission can be selected',async t=>{
  for(const data of [{guildId:id(500)},{type:13},{id:id(500)},{permissionsFor:()=>({has:bits=>!bits.includes(P.Speak)})}]){
    const f=await fixture(t);Object.assign(f.targets.get(id(3)),data);
    await f.click(await f.open('pick-add'),'add',[id(3)]);
    assert.equal(f.state().writes,0);assert.deepEqual((await f.saved()).targetIds,[room]);
  }
  const f=await fixture(t);f.targets.get(id(4)).permissionsFor=()=>({has:bits=>!bits.includes(P.ReadMessageHistory)});
  await f.click(await f.open('pick-lobby'),'lobby',[id(4)]);assert.equal(f.state().writes,0);assert.equal(f.s.stage,null);
});
test('the current page scopes removal, only affected reservations are reviewed, duplicate names are distinguished',async t=>{
  const all=Array.from({length:125},(_,n)=>id(n+2)),f=await fixture(t,{targetIds:all});
  const list=await f.open('pick-remove'),control=find(list.result,'remove');
  assert.equal(control.options.length,12);assert.equal(control.max_values,10);
  assert.notEqual(control.options[1].description,control.options[2].description);
  const second=await f.click(list,'targets-next');
  await f.click(list,'remove',[id(3)]);await f.click(second,'remove',[id(3)]);assert.equal(f.s.stage,null);
  f.pending.set('a',all[12]);f.pending.set('b',all[0]);
  const preview=await f.click(second,'remove',[all[12],all[13]]);
  assert.match(body(preview),/125件 → 123件/);assert.match(body(preview),/予約 \*\*1件/);assert.match(body(preview),/DiscordのVCは残ります/);
  assert.equal(f.state().writes,0);await f.click(preview,'save');
  assert.deepEqual(f.effects,['remove']);assert.equal(f.state().held,false);
  assert.deepEqual((await f.saved()).targetIds,all.filter((_,i)=>i!==12&&i!==13));
  assert.equal(entryAffected({action:'remove',value:all[0]},all[1]),false);
  assert.equal(entryAffected({action:'remove',value:[all[0],all[1]]},all[1]),true);
  const page=adminScreen({id:'example',view:'overview',page:90},standardFull(all));
  assert.match(page.embeds[0].data.description,/11\/11/);assert.ok(page.embeds[0].data.description.includes(all.at(-1)));
});
function standardFull(targetIds){return {...standard(),targetIds};}
test('missing, duplicate, out of range, over-capacity and mixed invalid selections never partially change a settings object',()=>{
  for(const values of [undefined,[],[room,room],[id(3),room],[lobby],['@everyone'],[null],Array.from({length:11},(_,n)=>id(n+3))])assert.throws(()=>targetSelection('add',values,standard()));
  const full=standardFull(Array.from({length:124},(_,n)=>id(n+3)));
  assert.throws(()=>targetSelection('add',[id(180),id(181)],full));
  assert.equal(find(adminScreen({id:'x',view:'pick-add'},full),'add').max_values,1);
  const copy=structuredClone(full);
  assert.throws(()=>changeSettings(full,'remove',[id(3),id(200)]));assert.deepEqual(full,copy);
});
test('the same number of different reservations requires a new review with a new button',async t=>{
  const f=await fixture(t);f.pending.set('previous',room);
  const preview=await f.click(await f.open('nav-audio'),'toggle-voice');
  f.pending.clear();f.pending.set('later',room);
  const next=await f.click(preview,'save');assert.match(body(next),/入室予約が変わった/);
  assert.notEqual(find(next.result,'save').custom_id,find(preview.result,'save').custom_id);
  await f.click(preview,'save');assert.equal(f.state().writes,0);
  f.pending.clear();await f.click(next,'save');assert.equal(f.state().writes,1);
  assert.equal((await f.saved()).voice,false);assert.deepEqual(f.effects,['voice']);
});
test('a reservation that starts after the temporary file is written still prevents immediate cancellation',async t=>{
  const f=await fixture(t);
  const update=f.settings.update.bind(f.settings);
  let checks=0;f.settings.update=(change,check,before)=>update(change,async()=>{await check();if(++checks===2)f.pending.set('new',room);},before);
  const result=await f.click(await f.open('nav-audio'),'toggle-voice');
  assert.match(body(result),/入室予約が変わった/);assert.equal((await f.saved()).voice,true);assert.equal(f.state().writes,0);
  assert.deepEqual(await readdir(f.dir),['settings.json']);assert.deepEqual(f.effects,[]);
  await f.click(result,'save');assert.equal((await f.saved()).voice,false);
});
test('dice and direct entry settings preserve reservations and the admission panel, and equal values skip a write',async t=>{
  const f=await fixture(t,{panel:{channelId:lobby,messageId:id(9)}});f.pending.set('a',room);
  const view=await f.open('nav-overview');await f.click(view,'toggle-dice');await f.click(view,'toggle-dice');
  assert.equal(f.settings.chatDiceEnabled,false);assert.equal(f.state().writes,1);
  const vc=await f.open('nav-vc');
  const preview=await f.click(vc,'toggle-enforce');assert.equal(f.state().writes,1);await f.click(preview,'save');
  assert.equal((await f.saved()).enforce,false);assert.deepEqual(f.effects,[]);
  const form=await f.click(await f.open('nav-vc'),'form-seconds');
  const noChange=await f.submit(form,'5');assert.match(body(noChange),/変更はありません/);
  assert.equal(f.state().writes,2);assert.deepEqual(f.effects,[]);
});
test('old and incomplete modal IDs, changed settings, other channels and non-modal submits are refused',async t=>{
  for(const [view,action,value] of [['nav-vc','form-seconds','8'],['nav-audio','form-volume','40'],['nav-words','form-new-word',{surface:'Astral',reading:'あすとらる'}]]){
    const f=await fixture(t),page=await f.open(view);
    const first=await f.click(page,action),second=await f.click(page,action);
    const submitId=second.modal.custom_id;
    await f.submit(first,value);
    for(const partial of [submitId.split(':').slice(0,3).join(':'),submitId+':ignored',submitId+':']){
      await f.submit({modal:{custom_id:partial}},value);
    }
    await f.send(submitId,{channelId:id(999)});await f.send(submitId,{user:{id:id(999)}});
    assert.equal(f.state().writes,0);
    await f.settings.update(c=>{c.voice=false;});
    await f.submit(second,value);assert.equal(f.state().writes,1);
    const form=await f.click(await f.open(view),action);
    await f.send(form.modal.custom_id,{isModalSubmit:()=>false,fields:{getTextInputValue:()=>value}});
    assert.equal(f.state().writes,1);
    const fresh=await f.click(await f.open(view),action);await f.submit(fresh,value);await f.submit(fresh,value);
    assert.equal(f.state().writes,2);
  }
});
test('discard and save resolve only the exact preview displayed, even after picking a different channel',async t=>{
  const f=await fixture(t),preview=await f.click(await f.open('pick-lobby'),'lobby',[id(6)]);
  await f.click(preview,'discard');
  const newer=await f.click(await f.open('pick-lobby'),'lobby',[id(7)]);
  await f.click(preview,'save');await f.click(preview,'discard');await f.open('save');assert.equal(f.state().writes,0);
  assert.ok(f.s.stage);
  await f.click(newer,'save');assert.equal((await f.saved()).lobbyId,id(7));assert.equal(f.state().writes,1);
});
test('the maximum v1 document remains readable, private files have restricted mode and oversized input is left untouched',async t=>{
  const f=await fixture(t);
  await f.settings.update(c=>{
    c.targetIds=Array.from({length:125},(_,n)=>id(n+2));
    c.words=Array.from({length:100},(_,n)=>({surface:`${n}`.padStart(32,'あ'),reading:'ナ'.repeat(40)}));
  });
  const loaded=await new SettingsStore(f.path,standard()).load();assert.deepEqual(loaded,f.settings.get());
  assert.equal((await stat(f.path)).mode&0o777,0o600);
  await writeFile(f.path,' '.repeat(128*1024+1));await assert.rejects(new SettingsStore(f.path,standard()).load());
  assert.equal((await stat(f.path)).size,128*1024+1);
});
