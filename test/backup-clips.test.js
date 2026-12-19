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

function samples(frames){
  const wav=Buffer.alloc(44+frames*8);
  wav.write('RIFF');wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);
  wav.writeUInt16LE(1,20);wav.writeUInt16LE(2,22);wav.writeUInt32LE(48000,24);wav.writeUInt32LE(192000,28);
  wav.writeUInt16LE(4,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(wav.length-44,40);
  for(let n=0;n<frames;n++)for(let offset=0;offset<8;offset+=2)wav.writeUInt16LE(n&65535,44+n*8+offset);
  return wav;
}
test('exact duplicated Core samples fit longer clips in the original budget and round-trip all 65536 sample values',()=>{
  const {clips,abort}=fixture(),original=samples(65536);
  const item=clips.prepare('original');item.append(original);item.append(original);item.complete();item.playing();
  assert.equal(clips.bytes,2*(44+65536*2));
  const replay=clips.prepare('original').replay;
  assert.equal(replay.length,2);assert.ok(replay.every(w=>w.equals(original)));
  replay[0][100]^=1;assert.ok(clips.prepare('original').replay[0].equals(original));
  abort.abort();assert.equal(clips.bytes,0);
});
test('a single different sample, a nonstandard WAV, or an unaligned buffer cannot silently alter audio',()=>{
  for(const index of [0,16,22,36,44,46,48,50,1091,-1]){
    const {clips,abort}=fixture(),original=Buffer.alloc(1093).subarray(1);
    samples(131).copy(original);if(index>=0)original[index]^=1;
    const item=clips.prepare('speech');item.append(original);item.playing();item.complete();
    assert.equal(clips.bytes,index<0?44+131*2:original.length);
    assert.ok(clips.prepare('speech').replay[0].equals(original));abort.abort();
  }
});
test('even ideal duplicated samples stay inside the per-clip limit and never appear before authorized playback',()=>{
  const {clips,abort}=fixture(),item=clips.prepare('long');
  const wav=samples(32768);
  for(let i=0;i<8;i++)item.append(wav);
  item.complete();item.playing();
  assert.equal(clips.bytes,0);assert.equal(clips.prepare('long').replay,undefined);
  abort.abort();
});
