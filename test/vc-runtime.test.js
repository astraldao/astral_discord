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
