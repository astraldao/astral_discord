import test from 'node:test';
import assert from 'node:assert/strict';
import {createBackupAccess} from '../src/backup-access.js';

function fixture(){
  const calls=[],people=new Map(),states=new Map(),denied=new Set(),s={owner:'owner',voiceId:'voice',textId:'source',abort:new AbortController()};
  let stamp=0;
  function join(id,bot=false){
    const member={id,user:{bot},voice:{channelId:'voice'}};
    people.set(id,member);states.set(id,{id,channelId:'voice'});return member;
  }
  const owner=join('owner'),bot=join('bot',true);
  join('guest');join('helper',true);
  states.set('unrelated',{id:'unrelated',channelId:'elsewhere'});
  const channel=id=>({id,permissionsFor:member=>({has:()=>!denied.has(member.id)})});
  const guild={client:{user:{id:'bot'}},voiceStates:{cache:states},shard:{send(){}},
    channels:{fetch:async(id,options)=>{assert.ok(options.force);calls.push(id);return channel(id);}},
    members:{
      fetchMe:async({force})=>{assert.ok(force);calls.push('me');return bot;},
      fetch:async({user,force,withPresences,time})=>{
        assert.equal(force,true);calls.push(user);
        if(!Array.isArray(user))return people.get(user);
        assert.equal(withPresences,false);assert.ok(time>0&&time<3000);
        return guild.batch(user);
      },
    },batch:ids=>new Map(ids.map(id=>[id,people.get(id)])),
  };
  const check=createBackupAccess(guild,()=>stamp);
  return {check:()=>check(s),s,guild,owner,bot,calls,join,denied,advance:ms=>stamp+=ms};
}
test('the access check requests only VC members in one batch, with fresh channels and no roster or permission cache',async()=>{
  const f=fixture();await f.check();
  assert.deepEqual(f.calls,['source','voice',['owner','bot','guest','helper']]);
  f.calls.length=0;f.s.textId='voice';f.denied.add('helper');await f.check();
  assert.deepEqual(f.calls,['voice',['owner','bot','guest','helper']]);
  f.denied.add('guest');await assert.rejects(f.check(),{code:'AUDIENCE'});
  f.denied.clear();f.bot.voice.serverMute=true;await assert.rejects(f.check(),{code:'ACCESS'});
  f.bot.voice.serverMute=false;f.owner.voice.channelId='elsewhere';await assert.rejects(f.check(),{code:'OWNER'});
});
test('joins while fetching, missing member objects and partial gateway results require additional checks',async()=>{
  const f=fixture(),batch=f.guild.batch;
  f.guild.batch=ids=>{const result=batch(ids);result.delete('guest');f.join('late');return result;};
  f.denied.add('late');await assert.rejects(f.check(),{code:'AUDIENCE'});
  assert.ok(f.calls.includes('late'));assert.ok(f.calls.includes('guest'));
  const lost=fixture();lost.guild.voiceStates.cache.set('unknown',{id:'unknown',channelId:'voice'});
  await assert.rejects(lost.check(),{code:'AUDIENCE'});
  const moved=fixture();moved.guild.voiceStates.cache.delete('owner');await assert.rejects(moved.check(),{code:'AUDIENCE'});
});
test('gateway unavailability falls back to forced reads and avoids repeated attempts during cooldown',async()=>{
  const f=fixture(),normal=f.guild.batch;
  f.guild.batch=()=>{throw Error('unavailable');};await f.check();
  assert.deepEqual(f.calls.slice(-4),['owner','me','guest','helper']);
  f.guild.batch=normal;f.calls.length=0;f.denied.add('guest');
  await assert.rejects(f.check(),{code:'AUDIENCE'});assert.equal(f.calls.some(Array.isArray),false);
  f.advance(60000);f.denied.clear();await f.check();assert.equal(f.calls.filter(Array.isArray).length,1);
  f.calls.length=0;f.guild.shard=null;await f.check();assert.equal(f.calls.some(Array.isArray),false);
});
test('gateway request rate and ID count stay bounded, and fallback cannot bypass authorization',async()=>{
  const f=fixture();
  for(let i=0;i<36;i++)await f.check();
  f.calls.length=0;f.denied.add('owner');await assert.rejects(f.check(),{code:'AUDIENCE'});assert.equal(f.calls.some(Array.isArray),false);
  f.advance(60000);f.denied.clear();await f.check();assert.equal(f.calls.filter(Array.isArray).length,1);
  f.calls.length=0;for(let i=0;i<97;i++)f.join('extra'+i);
  f.denied.add('extra96');await assert.rejects(f.check(),{code:'AUDIENCE'});assert.equal(f.calls.some(Array.isArray),false);
});
