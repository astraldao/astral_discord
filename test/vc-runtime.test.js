import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Collection} from 'discord.js';
import {createGuildRuntime} from '../src/guild-runtime.js';
import {createSharedBotResources} from '../src/shared-bot-resources.js';
import {A,B,D,G,U,fakeGuild} from './helpers/server-network-fixture.js';

async function fixture(t,activity=()=>()=>{}){
  const root=await mkdtemp(join(tmpdir(),'astral-vc-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const {g,admin}=fakeGuild(G);
  g.commands={fetch:async()=>new Collection(),create:async command=>command};
  const runtime=await createGuildRuntime({
    guild:g,root,env:{GUILD_ID:G},client:{options:{intents:{has:()=>true}},user:{id:B}},
    sharedResources:createSharedBotResources(),
    resourcePresence:{activity,track:async operation=>operation()},
    runtimeEnv:{tail:Promise.resolve()},updateClient:{request:async()=>({})},
    diceJudge:{enabled:false},voiceProbe:{busy:false},botVersion:'test',
    network:{ui:{open:async()=>{},handle:async()=>{}}},
  });
  t.after(async()=>{runtime.freeze();await runtime.drain();});
  runtime.activate();
  return {runtime,g,admin};
}

test('VC callbacks acknowledge before presence bookkeeping and skip a second callback after 10062 or 40060',async t=>{
  const order=[];
  const {runtime,admin}=await fixture(t,()=>{order.push('presence');return()=>{};});
  await runtime.settings.update(c=>{c.lobbyId=A;c.targetIds=[D];});
  admin.voice={channelId:null};
  const warn=t.mock.method(console,'warn',()=>{});
  const button={
    guildId:G,user:{id:U},channelId:A,customId:'vc:open',createdTimestamp:Date.now()-3100,
    isChatInputCommand:()=>false,isButton:()=>true,isStringSelectMenu:()=>false,
    async deferReply(){order.push('ack');this.deferred=true;},
    async editReply(){order.push('edit');},
    async reply(){assert.fail('unexpected callback');},
  };
  await runtime.interaction({...button});
  assert.deepEqual(order,['ack','presence','edit']);
  for(const code of [10062,40060]){
    order.length=0;
    await runtime.interaction({...button,async deferReply(){
      order.push('ack');
      throw Object.assign(new Error('private request'),{code});
    }});
    assert.deepEqual(order,['ack']);
    const [label,body]=warn.mock.calls.at(-1).arguments;
    assert.equal(label,'VC操作:');
    const logged=JSON.parse(body);
    assert.equal(logged.code,code);assert.equal(logged.phase,'ack');
    assert.ok(logged.ageMs>=3100);assert.ok(logged.elapsedMs>=0);
    assert.doesNotMatch(body,/private request/);
  }
});

test('direct joins still request the lobby once and distinguish a disconnected member from an abort',async t=>{
  const {runtime,g,admin}=await fixture(t);
  await runtime.settings.update(c=>{c.lobbyId=A;c.targetIds=[D];});
  const warn=t.mock.method(console,'warn',()=>{});
  const moves=[];
  for(const error of [Object.assign(new Error('disconnected'),{code:40032}),new DOMException('private abort','AbortError'),null]){
    await runtime.voice({channelId:null},{guild:g,id:U,member:admin,channelId:D,async setChannel(id){
      moves.push(id);
      if(error)throw error;
    }});
  }
  assert.deepEqual(moves,[A,A,A]);
  assert.deepEqual(warn.mock.calls.map(call=>call.arguments),[['ロビー移動:',JSON.stringify({code:20,kind:'AbortError'})]]);
});

test('VC listing uses registered cached channels and countdown refreshes from Discord before moving',async t=>{
  const {runtime,g,admin}=await fixture(t);
  await runtime.settings.update(c=>{c.lobbyId=A;c.targetIds=[D];c.voice=false;c.seconds=3;});
  let memberReads=0,channelReads=0,wholeGuildReads=0,resolveMove;
  const moved=new Promise(resolve=>{resolveMove=resolve;});
  admin.displayName='利用者';
  admin.displayAvatarURL=()=>null;
  admin.voice={channelId:A,async setChannel(channel){resolveMove(channel.id);}};
  g.members.cache=new Collection([[U,admin]]);
  g.members.fetch=async()=>{memberReads++;return admin;};
  const channel={id:D,type:2,name:'行き先',members:new Collection(),permissionsFor:()=>({has:()=>true}),async send(){return {edit:async()=>{}};}};
  g.channels.cache.set(D,channel);
  g.channels.fetch=async (id,options)=>{
    if(!id)wholeGuildReads++;
    else if(options?.force)channelReads++;
    return g.channels.cache.get(id);
  };

  const reply={
    guildId:G,id:'entry',user:{id:U},channelId:A,customId:'vc:open',
    isChatInputCommand:()=>false,isButton:()=>true,isStringSelectMenu:()=>false,
    async deferReply(){this.deferred=true;},
    async deferUpdate(){this.deferred=true;},
    async editReply(message){this.result=message;},
  };
  await runtime.interaction(reply);
  assert.match(reply.result.embeds[0].toJSON().title,/入室先を選択/);
  assert.equal(wholeGuildReads,0);
  memberReads=0;
  await runtime.interaction({...reply,customId:'vc:select:0',values:[D],isButton:()=>false,isStringSelectMenu:()=>true});
  assert.equal(await moved,D);
  assert.equal(memberReads,4);
  assert.equal(channelReads,1);
});

test('ordinary chat checks the current dice setting without copying the settings dictionary',async t=>{
  const {runtime}=await fixture(t);
  const snapshots=t.mock.method(runtime.settings,'get');
  for(let n=0;n<100;n++)runtime.message({guildId:G,id:String(n),author:{id:U},content:'こんばんは'});
  assert.equal(snapshots.mock.callCount(),0);
  assert.equal(runtime.settings.chatDiceEnabled,true);
  await runtime.settings.update(c=>{c.chatDice=false;c.volume=55;});
  assert.equal(runtime.settings.chatDiceEnabled,false);
  assert.equal(runtime.settings.speechVolume,55);
});

test('private VC page buttons filter fresh room counts without reserving or moving',async t=>{
  const {runtime,g,admin}=await fixture(t);
  const ids=Array.from({length:6},(_,n)=>String(BigInt(D)+BigInt(n)));
  await runtime.settings.update(c=>{c.lobbyId=A;c.targetIds=ids;c.voice=false;});
  admin.voice={channelId:A,setChannel:()=>assert.fail('not a reservation')};
  for(const id of ids)g.channels.cache.set(id,{id,type:2,name:'卓'+id,permissionsFor:()=>({has:()=>true})});
  g.voiceStates={cache:new Collection([[B,{channelId:D,member:{user:{bot:false}}}]])};
  const click=async customId=>{
    const i={guildId:G,id:'vc-page',user:{id:U},channelId:A,customId,
      isChatInputCommand:()=>false,isButton:()=>true,isStringSelectMenu:()=>false,
      async deferUpdate(){this.deferred=true;},async editReply(message){this.result=message;}};
    await runtime.interaction(i);assert.ok(i.deferred);return i.result;
  };
  const first=await click('vc:page:0');
  assert.ok(first.components.flatMap(r=>r.toJSON().components).some(c=>c.custom_id==='vc:page:0:occupied'));
  const second=await click('vc:page:0:occupied');assert.deepEqual(second.components[0].toJSON().components[0].options.map(o=>o.value),[D]);
  g.voiceStates.cache.clear();const third=await click('vc:page:0:occupied');
  assert.match(third.embeds[0].toJSON().description,/条件に合うVCがなくなりました/);
});

test('typing in a slash option never leaves a screen, changes presence, consumes action limits or dispatches a feature',async t=>{
  let calls=0;
  const {runtime,g}=await fixture(t,()=>{calls++;return()=>{};});
  const fetch=t.mock.method(g.members,'fetch'),channels=t.mock.method(g.channels,'fetch');
  for(let n=0;n<15;n++){
    let values;
    await runtime.interaction({guildId:G,user:{id:U},commandName:'admin',isAutocomplete:()=>true,memberPermissions:{has:()=>true},
      options:{getFocused:()=>({name:'操作',value:'同期'})},respond:async rows=>{values=rows;}});
    assert.equal(values[0].value,'open-servers');
  }
  assert.equal(calls,0);assert.equal(fetch.mock.callCount(),0);assert.equal(channels.mock.callCount(),0);
  g.channels.cache.set(A,{id:A,permissionsFor:()=>({has:()=>true})});
  let result;
  await runtime.interaction({guildId:G,user:{id:U},channelId:A,isChatInputCommand:()=>true,commandName:'menu',isButton:()=>false,
    options:{getString:()=>null},async deferReply(){this.deferred=true;},async editReply(m){result=m;}});
  assert.match(JSON.stringify(result),/ボタン配置/);assert.equal(calls,1);
});
