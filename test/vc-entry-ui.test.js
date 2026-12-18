import test from 'node:test';
import assert from 'node:assert/strict';
import {ChannelType,PermissionFlagsBits as P} from 'discord.js';
import {lobbyEntryGuide,availableDestinations,destinationScreen} from '../src/vc-entry-ui.js';
test('visible lobby guide links to the lobby and explains how to continue without moving the member',async()=>{
  const member={},guild={id:'guild',channels:{fetch:async(id,options)=>{assert.equal(id,'lobby');assert.equal(options.force,true);return {id,type:ChannelType.GuildVoice,permissionsFor:m=>{assert.equal(m,member);return {has:()=>true};}};}}};
  const m=await lobbyEntryGuide({guild,member,lobbyId:'lobby'}),b=m.components.flatMap(r=>r.toJSON().components);
  assert.match(m.embeds[0].toJSON().description,/<#lobby>/);assert.match(m.embeds[0].toJSON().description,/入室先を確認/);
  assert.equal(b.find(c=>c.url).url,'https://discord.com/channels/guild/lobby');assert.ok(b.some(c=>c.custom_id==='menu:vc'&&c.style===1));assert.ok(b.some(c=>c.custom_id==='menu:open'));assert.deepEqual(m.attachments,[]);assert.deepEqual(m.allowedMentions.parse,[]);
});
test('hidden, deleted and changed-type lobbies disclose no ID or channel link',async()=>{
  for(const fetch of [async()=>null,async()=>{throw new Error('missing');},async()=>({id:'private-lobby',type:ChannelType.GuildText,permissionsFor:()=>({has:()=>true})}),async()=>({id:'private-lobby',type:ChannelType.GuildVoice,permissionsFor:()=>({has:()=>false})})]){
    const m=await lobbyEntryGuide({guild:{id:'guild',channels:{fetch}},member:{},lobbyId:'private-lobby'});
    assert.ok(!JSON.stringify(m).includes('private-lobby'));assert.ok(!m.components.flatMap(r=>r.toJSON().components).some(c=>c.url));assert.match(m.embeds[0].toJSON().description,/管理者/);
  }
});
test('visible lobby without Connect explains permissions and does not offer a primary retry',async()=>{
  const m=await lobbyEntryGuide({guild:{id:'guild',channels:{fetch:async()=>({id:'lobby',type:ChannelType.GuildVoice,permissionsFor:()=>({has:p=>p===P.ViewChannel})})}},member:{},lobbyId:'lobby'});
  assert.match(m.embeds[0].toJSON().description,/閲覧・接続権限/);assert.ok(!m.components.flatMap(r=>r.toJSON().components).some(c=>c.style===1));
});

test('available rooms scan voice states once without exposing private, full, or muted destinations',()=>{
  const member={},bot={},targetIds=['empty','active','hidden','full','muted','lobby','missing'];
  let scans=0;
  const guild={members:{me:bot},channels:{cache:new Map()},voiceStates:{cache:{values(){
    scans++;
    return ['active','empty','full','hidden','missing'].map(channelId=>({channelId,member:{user:{bot:channelId==='empty'}}}));
  }}}};
  for(const [n,id] of targetIds.slice(0,-1).entries())guild.channels.cache.set(id,{
    id,type:ChannelType.GuildVoice,name:id,rawPosition:10-n,userLimit:id==='full'?1:4,
    get members(){return assert.fail('built per-channel collection');},
    permissionsFor:m=>({has:bits=>!(id==='hidden'&&m===member||id==='muted'&&m===bot&&bits===P.Speak)}),
  });
  const results=availableDestinations(guild,member,{lobbyId:'lobby',targetIds,voice:true});
  assert.equal(scans,1);assert.deepEqual(results.map(c=>[c.name,c.count]),[['active',1],['empty',0]]);
});
test('VC filters retain scope across pages, clamp changes, fit Unicode limits and always offer a way back',()=>{
  const rooms=Array.from({length:60},(_,i)=>({id:String(i),name:'🌕'.repeat(60),parent:'長'+'🌗'.repeat(60),count:i%2,limit:3}));
  const controls=m=>m.components.flatMap(r=>r.toJSON().components);
  const first=destinationScreen(rooms,5,'vc:page:0:empty');
  const options=controls(first)[0].options;assert.equal(options.length,25);
  assert.ok(options.every(o=>Number(o.value)%2===0&&[o.label,o.description].every(x=>x.length<=100&&x.isWellFormed())));
  const next=controls(first).find(b=>b.custom_id==='vc:page:1:empty');assert.ok(next);
  const last=destinationScreen(rooms,5,next.custom_id);assert.equal(controls(last)[0].options.length,5);
  const busy=destinationScreen(rooms.slice(0,10),5,'vc:page:3:occupied');
  assert.deepEqual(controls(busy)[0].options.map(o=>o.value),['1','3','5','7','9']);
  for(const list of [[],rooms.filter(r=>r.count)]){
    const m=destinationScreen(list,5,'vc:page:1:empty');assert.ok(!controls(m).some(c=>c.type===3));
    assert.ok(controls(m).some(c=>c.custom_id==='vc:page:0'));assert.ok(controls(m).some(c=>c.custom_id==='menu:open'));
  }
  for(const m of [first,last,busy,destinationScreen(rooms.slice(0,10),5,'vc:open')]){
    assert.ok(m.components.length<=4);assert.ok(m.components.every(r=>r.toJSON().components.length<=3));
  }
});
