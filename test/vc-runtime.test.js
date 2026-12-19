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
  const sharedResources=createSharedBotResources();
  const runtime=await createGuildRuntime({
    guild:g,root,env:{GUILD_ID:G},client:{options:{intents:{has:()=>true}},user:{id:B}},
    sharedResources,
    resourcePresence:{activity,track:async operation=>operation()},
    runtimeEnv:{tail:Promise.resolve()},updateClient:{request:async()=>({})},
    diceJudge:{enabled:false},voiceProbe:{busy:false},botVersion:'test',
    network:{ui:{open:async()=>{},handle:async()=>{}}},
  });
  t.after(async()=>{runtime.freeze();await runtime.drain();});
  runtime.activate();
  return {runtime,g,admin,queue:sharedResources.entryQueue};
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
  assert.equal(memberReads,3);
  assert.equal(channelReads,2);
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

async function reservation(t,{block=false,queued=false,onMove,onRefresh}={}){
  const {runtime,g,admin,queue}=await fixture(t);
  const gate=Promise.withResolvers();
  if(queued){void queue.add(()=>gate.promise);t.after(()=>gate.resolve());}
  await runtime.settings.update(c=>{c.lobbyId=A;c.targetIds=[D];c.voice=false;c.seconds=3;});
  const reached=Promise.withResolvers(),done=Promise.withResolvers(),first=Promise.withResolvers(),release=Promise.withResolvers();
  t.after(()=>release.resolve());
  const sent=[],publicEdits=[],attempts=[];let publicCount=0,refreshes=0,botChecks=0;
  const room={id:D,type:2,name:'当日の卓',members:new Collection(),permissionsFor:()=>({has:()=>true}),
    async send(){publicCount++;return {async edit(message){publicEdits.push(message);}};}};
  admin.displayName='利用者';admin.displayAvatarURL=()=>null;
  admin.voice={channelId:A,async setChannel(channel){attempts.push(channel.id);reached.resolve();await onMove?.();}};
  g.members.cache=new Collection([[U,admin]]);
  g.members.fetchMe=async options=>{assert.equal(options.force,true);botChecks++;return g.members.me;};
  g.members.fetch=async()=>admin;
  g.channels.cache.set(D,room);
  g.channels.fetch=async (id,options)=>{
    if(id===D&&options?.force){refreshes++;onRefresh?.(room,refreshes);}
    return g.channels.cache.get(id);
  };
  function control(customId,values,id='entry',user=U){
    return {id,user:{id:user},guildId:G,channelId:A,customId,values,message:{id,flags:{has:()=>true}},
      isChatInputCommand:()=>false,isButton:()=>!values,isStringSelectMenu:()=>!!values,isAnySelectMenu:()=>!!values,isModalSubmit:()=>false,
      async deferUpdate(){this.deferred=true;},async deferReply(){this.deferred=true;},
      async editReply(m){this.result=m;},async reply(m){this.result=m;this.replied=true;}};
  }
  const select=control('vc:select:0',[D]);
  select.editReply=async m=>{
    sent.push(m);
    if(sent.length===1){first.resolve();if(block)await release.promise;}
    const title=m.embeds[0].toJSON().title;
    if(/入室しました|キャンセルしました|入室を中止|移動結果/.test(title))done.resolve();
  };
  const click=async(...args)=>{const i=control(...args);await runtime.interaction(i);return i;};
  await runtime.interaction(select);await first.promise;
  return {g,runtime,room,admin,click,sent,publicEdits,attempts,proceed:()=>gate.resolve(),done:done.promise,moved:reached.promise,release:()=>release.resolve(),counts:()=>[publicCount,refreshes,botChecks]};
}
test('a stalled reservation view does not delay the move and late progress never replaces a terminal edit',{timeout:12000},async t=>{
  const f=await reservation(t,{block:true});
  await f.moved;await new Promise(resolve=>setImmediate(resolve));
  try{
    assert.equal(f.sent.length,1);assert.deepEqual(f.counts(),[1,2,2]);
    assert.equal(f.runtime.voiceBusy(),false);assert.equal(f.runtime.busy(),true);
  }finally{f.release();}
  await f.done;assert.equal(f.sent.length,2);assert.match(JSON.stringify(f.sent.at(-1)),/入室しました/);
  assert.deepEqual(f.attempts,[D]);assert.equal(f.publicEdits.length,1);
});
test('another private view can cancel even when its destination is hidden and the original status edit has stalled',{timeout:9000},async t=>{
  const f=await reservation(t,{block:true});
  const wrong=await f.click('vc:cancel:entry',undefined,'else','unknown');assert.match(JSON.stringify(wrong.result),/キャンセルできません/);
  const status=await f.click('vc:open',undefined,'new');assert.match(JSON.stringify(status.result),/当日の卓/);
  f.room.permissionsFor=member=>({has:()=>member!==f.admin});
  const hidden=await f.click('vc:open',undefined,'new');
  assert.doesNotMatch(JSON.stringify(hidden.result),/当日の卓/);
  const id=hidden.result.components[0].toJSON().components[0].custom_id;
  assert.equal(id,'vc:cancel:entry');
  const click=f.click(id,undefined,'new');await new Promise(resolve=>setImmediate(resolve));f.release();
  const canceled=await click;await f.done;
  assert.match(JSON.stringify(canceled.result),/キャンセルしました/);
  assert.match(JSON.stringify(f.sent.at(-1)),/キャンセルしました/);
  assert.deepEqual(f.attempts,[]);assert.ok(f.publicEdits.length<=1);
});
test('fresh revocation and an unconfirmed Discord move both stop without a second attempt',{timeout:12000},async t=>{
  const [revoked,unknown]=await Promise.all([
    reservation(t,{onRefresh(room,n){if(n===2)room.permissionsFor=()=>({has:()=>false});}}),
    reservation(t,{onMove:()=>{throw new Error('PRIVATE_ERROR');}}),
  ]);
  await Promise.all([revoked.done,unknown.done]);
  assert.equal(revoked.attempts.length,0);assert.match(JSON.stringify(revoked.sent.at(-1)),/行き先の登録/);
  assert.deepEqual(unknown.attempts,[D]);assert.match(JSON.stringify(unknown.sent.at(-1)),/移動結果/);
  assert.match(JSON.stringify(unknown.publicEdits),/自動で移動し直すことはありません/);
  assert.doesNotMatch(JSON.stringify([unknown.publicEdits,unknown.sent]),/PRIVATE_ERROR/);
  let bounced=0;
  const update={guild:unknown.g,id:U,member:unknown.admin,channelId:D,setChannel:async()=>{bounced++;}};
  await unknown.runtime.voice({channelId:A},update);
  assert.equal(bounced,0);
});

test('old move grants cannot cover a second transition or an unrelated lobby, and a last-second lobby exit stops admission',{timeout:14000},async t=>{
  const out=Promise.withResolvers();
  const [other,switched,revoked]=await Promise.all([
    reservation(t),
    reservation(t,{onMove:()=>{throw Object.assign(new Error('PRIVATE'),{status:403});}}),
    reservation(t,{onRefresh(room,n){if(n===2)out.resolve();}}),
  ]);
  await out.promise;revoked.admin.voice.channelId=null;
  await Promise.all([other.done,switched.done,revoked.done]);
  assert.deepEqual(revoked.attempts,[]);
  assert.match(JSON.stringify(revoked.sent.at(-1)),/ロビー退出/);
  for(const ctx of [other,switched]){
    const moves=[],after={guild:ctx.g,id:U,member:ctx.admin,channelId:D,setChannel:async id=>moves.push(id)};
    await ctx.runtime.voice({channelId:ctx===other?'unrelated':A},after);
    await ctx.runtime.voice({channelId:A},after);
    assert.deepEqual(moves,[A,A]);
  }
});

test('real queued admissions survive a dice change and another VC being removed, but removing their own target cancels only that entry',{timeout:13000},async t=>{
  const other='777777777777777777';
  async function attempt(kind){
    const f=await reservation(t,{queued:true});
    f.g.channels.cache.set(A,{id:A,permissionsFor:()=>({has:()=>true})});
    const act=(i,key,values)=>{
      const control=i.result.components.flatMap(row=>row.toJSON().components).find(b=>b.custom_id?.split(':')[2]===key);
      assert.ok(control,`missing ${key}`);return f.click(control.custom_id,values);
    };
    if(kind==='dice'){
      const page=await f.click('admin:open-feature:nav-overview');
      await act(page,'toggle-dice');
      assert.equal(f.runtime.settings.chatDiceEnabled,false);
    }else{
      await f.runtime.settings.update(c=>{c.targetIds.push(other);});
      const panel=await f.click('admin:open-feature:nav-vc');
      const targets=await act(panel,'pick-remove');
      const review=await act(targets,'remove',[kind==='mine'?D:other]);
      assert.match(JSON.stringify(review.result),kind==='mine'?/取り消されます/:/取り消される入室予約はありません/);
      await act(review,'save');assert.deepEqual(f.runtime.settings.get().targetIds,[kind==='mine'?other:D]);
    }
    f.proceed();
    if(kind==='mine'){
      await new Promise(resolve=>setImmediate(resolve));
      assert.match(JSON.stringify(f.sent.at(-1)),/予約を取り消しました/);
      assert.deepEqual(f.attempts,[]);
    }else{
      await f.done;assert.deepEqual(f.attempts,[D]);
    }
  }
  await Promise.all(['dice','other','mine'].map(attempt));
});
