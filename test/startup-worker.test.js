import test from 'node:test';
import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import {once} from 'node:events';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {G,S} from './helpers/server-network-fixture.js';

test('the supervised worker accepts commands while optional work is blocked and drains without duplicate activation or edits',{timeout:20000},async t=>{
  const cwd=await mkdtemp(join(tmpdir(),'startup-test-'));
  const worker=fork(new URL('./helpers/startup-child.js',import.meta.url),[],{cwd,execArgv:[],env:{
    GUILD_ID:G,DISCORD_TOKEN:'offline',ASTRAL_SUPERVISED:'1',ASTRAL_BACKUP_TTS:'1',
  },silent:true});
  const events=[],exited=once(worker,'exit');
  worker.on('message',m=>events.push(m));
  t.after(async()=>{if(worker.exitCode===null)worker.kill('SIGKILL');await exited;await rm(cwd,{force:true,recursive:true});});
  async function wait(predicate){
    const found=events.find(predicate);if(found)return found;
    return new Promise((resolve,reject)=>{
      const stop=()=>{worker.off('exit',fail);worker.off('message',read);};
      const fail=()=>{stop();reject(new Error('worker exited too soon'));};
      const read=m=>{if(predicate(m)){stop();resolve(m);}};
      worker.on('exit',fail);worker.on('message',read);
    });
  }
  const seen=type=>wait(m=>m.type===type);
  const suggest=async(guildId,request)=>{
    worker.send({type:'suggest',guildId,request});
    return (await wait(m=>m.type==='suggestion'&&m.request===request)).value;
  };
  await seen('worker-ready');
  assert.deepEqual(events,[{type:'worker-ready'}]);
  assert.equal(await suggest(G,'before'),null);
  worker.send({type:'activate'});worker.send({type:'activate'});
  await Promise.all(['editing-lobby','loading-sub','profile'].map(seen));
  assert.equal(await suggest(G,'active'),'read');
  assert.equal(await suggest(S,'loading'),null);
  worker.send({type:'prepare-update',id:'busy'});
  assert.equal((await seen('update-busy')).id,'busy');
  worker.send({type:'resolve'});
  await seen('editing-calendar');
  await seen('sub-registered');
  assert.equal(await suggest(S,'after'),'read');
  worker.send({type:'scenario',action:'menu'});
  const home=await seen('screen-menu');assert.match(home.title,/シナリオ検索/);
  worker.send({type:'scenario',action:'local',customId:home.id});
  const form=await seen('form');
  worker.send({type:'scenario',action:'submit',customId:form.id});
  const result=await seen('screen-submit');assert.match(result.title,/星の神話、エンドロール/);
  worker.send({type:'scenario',action:'again'});
  const second=await seen('screen-again');
  worker.send({type:'scenario',action:'talklocal',customId:second.id});
  assert.match((await seen('chat-welcome')).title,/どんな卓/);
  await seen('screen-talklocal');
  worker.send({type:'dialogue',text:'2人でCoC、無料で'});
  assert.match((await seen('chat-result')).title,/煉瓦と硝子/);
  for(const kind of ['editing-lobby','loading-sub','profile','editing-calendar'])assert.equal(events.filter(m=>m.type===kind).length,1);
  worker.send({type:'prepare-update',id:'done'});
  const end=await wait(m=>m.id==='done');
  assert.equal(end.type,'update-stopped');assert.equal((await exited)[0],0);
});
