import test from 'node:test';
import assert from 'node:assert/strict';
import {createBackupClips} from '../src/backup-clips.js';

function fixture(){
  const abort=new AbortController(),timers=new Map();
  let t=0,sequence=0;
  const clips=createBackupClips(abort.signal,{now:()=>t,
    schedule:(fn,ms)=>{assert.equal(ms,60000);timers.set(++sequence,fn);return sequence;},
    cancel:id=>timers.delete(id),
  });
  function add(text,bytes){
    const item=clips.prepare(text);
    item.append(Buffer.alloc(bytes));item.complete();item.playing();item.dispose();
  }
  return {abort,clips,add,timers,advance:ms=>t+=ms};
}
test('reused audio needs both a complete generation and authorized playback, in either order',()=>{
  for(const first of ['playing','complete']){
    const {clips,abort}=fixture(),text='PRIVATE_CLIP';
    const item=clips.prepare(text);item.append(Buffer.from('a'));item[first]();
    assert.equal(clips.prepare(text).replay,undefined);assert.equal(clips.bytes,0);
    item[first==='playing'?'complete':'playing']();
    assert.deepEqual(clips.prepare(text).replay,[Buffer.from('a')]);
    assert.equal(clips.prepare(text+'!').replay,undefined);
    assert.doesNotMatch(JSON.stringify(clips),/PRIVATE_CLIP/);
    abort.abort();assert.equal(clips.bytes,0);assert.throws(()=>clips.prepare(text));
  }
});
test('data has a hard TTL independent of hits, and expiry or session stop releases all timers',()=>{
  const {clips,add,advance,timers,abort}=fixture();
  add('one',128);advance(59999);assert.ok(clips.prepare('one').replay);
  advance(1);assert.equal(clips.prepare('one').replay,undefined);assert.equal(timers.size,0);
  add('two',64);timers.values().next().value();assert.equal(clips.bytes,0);
  add('three',128);abort.abort();assert.equal(clips.bytes,0);assert.equal(timers.size,0);
});
test('bound entries and bytes and never store discarded, silent, oversized or incomplete clips',()=>{
  const {clips,add,timers,abort}=fixture();
  for(let n=0;n<9;n++)add(String(n),128);
  assert.equal(timers.size,8);assert.equal(clips.prepare('0').replay,undefined);
  add('large',524288);add('other',524288);assert.equal(timers.size,2);assert.equal(clips.bytes,1048576);
  add('too much',524289);assert.equal(clips.prepare('too much').replay,undefined);
  for(const parts of [0,1,257]){
    const item=clips.prepare('discard');
    for(let n=0;n<parts;n++)item.append(Buffer.from([n]));
    if(parts===1)item.dispose();
    item.complete();item.playing();assert.equal(clips.prepare('discard').replay,undefined);
  }
  const late=clips.prepare('late');late.append(Buffer.alloc(128));late.playing();abort.abort();late.complete();assert.equal(clips.bytes,0);
});
