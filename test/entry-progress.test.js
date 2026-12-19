import test from 'node:test';
import assert from 'node:assert/strict';
import {entryProgress,secondsLeft,entryCountdown} from '../src/entry-progress.js';
import {reservationScreen} from '../src/vc-entry-ui.js';

const tick=()=>new Promise(resolve=>setImmediate(resolve));
test('a slow private reply cannot extend a countdown or replay obsolete seconds',async()=>{
  let at=0;const calls=[],finished=Promise.withResolvers(),pending=Promise.withResolvers();
  const progress=entryProgress(async value=>{calls.push([at,value]);if(value===5)await pending.promise;});
  const controller=new AbortController(),checks=[];
  await entryCountdown({deadline:5000,signal:controller.signal,now:()=>at,validate:async()=>checks.push(at),
    wait:async ms=>{await tick();at+=ms;},show:remaining=>{void progress.show(()=>remaining);}});
  assert.deepEqual(checks,[0,1000,2000,3000,4000]);assert.equal(at,5000);
  const done=progress.finish(()=>{finished.resolve();return 'arrived';});
  void progress.show(()=>1);pending.resolve();await done;await finished.promise;
  assert.deepEqual(calls,[[0,5],[5000,'arrived']]);
});
test('progress coalesces bursts and survives rejected edits without delaying the last status',async()=>{
  const waiting=Promise.withResolvers(),calls=[];
  const progress=entryProgress(async n=>{calls.push(n);if(n===8){await waiting.promise;throw new Error('expired');}});
  void progress.show(()=>8);await tick();for(let n=7;n>=1;n--)void progress.show(()=>n);
  waiting.resolve();await progress.idle;
  await progress.finish(()=>0);await progress.finish(()=>-1);assert.deepEqual(calls,[8,1,0]);
});
test('a delayed event loop skips missed numbers and never shortens a configured delay or sends zero',async()=>{
  for(const seconds of [3,5,15]){
    const deadline=seconds*1000;
    let at=0;
    const shown=[];
    await entryCountdown({deadline,signal:new AbortController().signal,now:()=>at,
      wait:async ms=>{at+=ms+(at<10?1200:0);},validate:async()=>{at+=9.2;},show:n=>shown.push(n)});
    assert.ok(at>=deadline&&at<deadline+1);assert.equal(shown[0],seconds);
    assert.ok(!shown.includes(seconds-1));assert.equal(shown.at(-1),1);
    assert.equal(secondsLeft(deadline,at),0);
  }
});
test('cancellation while a check or timer is in progress cannot trigger another tick',async()=>{
  for(const step of ['check','delay']){
    const controller=new AbortController(),shown=[];
    await assert.rejects(entryCountdown({deadline:3000,signal:controller.signal,now:()=>0,
      validate:async()=>{if(step==='check')controller.abort();},
      wait:async(ms,value,{signal})=>{assert.equal(signal,controller.signal);controller.abort();},
      show:n=>shown.push(n)}),{name:'AbortError'});
    assert.equal(shown.length,step==='delay'?1:0);
  }
});
test('a second view shows reservation phases without exposing names or stale cancel actions',()=>{
  const job={config:{seconds:5},moving:false,interaction:{id:'reservation'},channelName:'NOT_VISIBLE',ahead:2};
  const render=(props,channel)=>reservationScreen({...job,...props},channel,1000);
  const body=(props,channel)=>render(props,channel).embeds[0].toJSON().description;
  assert.match(body({}),/前に.*2人/);assert.doesNotMatch(body({}),/NOT_VISIBLE/);
  assert.match(body({started:true,phase:'synthesis'}),/音声を準備/);
  assert.match(body({started:true,phase:'playback'}),/お知らせ/);
  assert.match(body({started:true,deadline:3250},{name:'卓A'}),/卓A[\s\S]+あと3秒/);
  assert.match(body({started:true,deadline:999}),/移動前の確認/);
  const buttons=render({started:true,moving:true}).components[0].toJSON().components;
  assert.equal(buttons[0].disabled,true);assert.deepEqual(buttons.map(b=>b.custom_id),['vc:cancel:reservation','menu:vc','menu:open']);
});
