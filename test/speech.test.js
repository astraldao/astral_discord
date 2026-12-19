import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readdir,readFile,writeFile,rm,stat,truncate} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {voiceEnvironment} from '../src/voice-environment.js';
import {announcementText,gentlePcm,synthesize,wavPcm} from '../src/speech.js';
function wave(frames=3000) {
  const b=Buffer.alloc(44+frames*4);b.write('RIFF');b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(2,22);b.writeUInt32LE(48000,24);b.writeUInt32LE(192000,28);b.writeUInt16LE(4,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(frames*4,40);for(let i=44;i<b.length;i+=2)b.writeInt16LE(30000,i);return b;
}
test('announces names with bounded text and ignores emoji/URLs',()=>{
  assert.equal(announcementText('あすとらる'),'あすとらるさんが、まもなく参加するのだ。');
  assert.equal(announcementText('✨'),'新しい方が、まもなく参加するのだ。');
  assert.ok(!announcementText('abc https://example.com').includes('https'));
  assert.ok(announcementText('a'.repeat(1000)).length<60);
});
test('attenuates without normalization and fades endpoints with a hard peak cap',()=>{
  const pcm=gentlePcm(wave(),30);assert.equal(pcm.readInt16LE(0),0);assert.equal(pcm.readInt16LE(pcm.length-2),0);
  assert.equal(pcm.readInt16LE(1500*4),9000);
  assert.equal(gentlePcm(wave(),60).readInt16LE(1500*4),10000);
});
test('rejects malformed, unsupported, and excessive WAV audio',()=>{
  assert.throws(()=>gentlePcm(Buffer.from('bad')));
  const b=wave();b.writeUInt32LE(24000,24);assert.throws(()=>gentlePcm(b));
  assert.throws(()=>gentlePcm(wave(),100));
});
test('cancelled requests do not spawn local synthesizer',async()=>{
  const controller=new AbortController();controller.abort();await assert.rejects(synthesize('test',controller.signal));
});

test('WAV inspection returns a bounded PCM view without changing samples or copying the full audio',()=>{
  const wav=wave(),before=Buffer.from(wav),pcm=wavPcm(wav);assert.equal(pcm.buffer,wav.buffer);assert.equal(pcm.byteOffset,wav.byteOffset+44);assert.equal(pcm.length,wav.length-44);assert.deepEqual(wav,before);assert.equal(pcm.readInt16LE(0),30000);
  const truncated=Buffer.from(wav);truncated.writeUInt32LE(wav.length,40);assert.throws(()=>wavPcm(truncated));const unsupported=Buffer.from(wav);unsupported.writeUInt16LE(1,22);assert.throws(()=>wavPcm(unsupported));
});

test('the gain table is bit-exact for stereo PCM, all sample values, overlapping fades and live volume changes',()=>{
  for(const frames of [1,2,47,96,287,288,289,1919,1920,1921,35000]){
    const wav=wave(frames);
    for(let at=44;at<wav.length;at+=2)wav.writeInt16LE(((at-44)/2)%65536-32768,at);
    for(const [volume,fadeMs] of [[10,1],[31,3],[60,20],[31,3]]){
      const actual=gentlePcm(wav,volume,{fadeMs}),expected=Buffer.alloc(frames*4);
      for(let offset=0;offset<expected.length;offset+=2){
        const n=Math.floor(offset/4),fade=48*fadeMs;
        const peak=Math.min(10000,Math.max(-10000,wav.readInt16LE(44+offset)*(volume/100)));
        expected.writeInt16LE(Math.round(peak*Math.min(1,n/fade,(frames-1-n)/fade)),offset);
      }
      assert.ok(actual.equals(expected),`${frames} frames, level ${volume}`);
    }
  }
});

test('local Python voice processes receive their runtime and dictionary paths without inheriting credentials',()=>{
  const env=voiceEnvironment(1,{PATH:'python',VOICEVOX_ROOT:'root',VOICEVOX_DICTIONARY:'dictionary',VOICEVOX_BACKUP_THREADS:'3',
    DISCORD_TOKEN:'PRIVATE',TOKEN:'PRIVATE',BEATAPI_API_KEY:'PRIVATE',GITHUB_TOKEN:'PRIVATE',PYTHONPATH:'PRIVATE',NODE_OPTIONS:'PRIVATE'});
  assert.doesNotMatch(JSON.stringify(env),/PRIVATE/);
  assert.deepEqual([env.PATH,env.VOICEVOX_ROOT,env.VOICEVOX_DICTIONARY,env.VOICEVOX_BACKUP_THREADS],['python','root','dictionary','1']);
  assert.equal(env.OMP_NUM_THREADS,'1');assert.equal(env.OPENBLAS_NUM_THREADS,'1');
});

async function scratch(t){
  const dir=await mkdtemp(join(tmpdir(),'astral-announcement-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return dir;
}
test('announcements reuse a private bounded cache, repair invalid entries and survive failed persistence',async t=>{
  const cache=await scratch(t),signal=new AbortController().signal,wav=wave();let calls=0;
  const render=async()=>{calls++;return wav;};
  const say=()=>synthesize('名前',signal,[],null,{cache,render});
  assert.ok((await say()).equals(wav));
  const [name]=await readdir(cache),path=join(cache,name);
  assert.match(name,/^[0-9a-f]{64}\.wav$/);assert.equal((await stat(path)).mode&0o777,0o600);
  assert.ok((await say()).equals(wav));assert.equal(calls,1);
  await truncate(path,4*1024*1024+1);assert.ok((await say()).equals(wav));assert.equal(calls,2);
  await writeFile(path,'corrupt');assert.ok((await say()).equals(wav));assert.equal(calls,3);
  assert.ok((await readFile(path)).equals(wav));
  assert.ok((await synthesize('別名',signal,[],null,{cache:path,render})).equals(wav));assert.equal(calls,4);
  assert.deepEqual(await readdir(cache),[name]);
});
test('failed and cancelled synthesis cannot poison an announcement cache',async t=>{
  const cache=await scratch(t),controller=new AbortController();
  const say=render=>synthesize('なまえ',controller.signal,[],null,{cache,render});
  await assert.rejects(say(()=>Buffer.from('bad')),/WAV/);
  await assert.rejects(say(()=>Buffer.alloc(4*1024*1024+1)),/長すぎ/);
  await assert.rejects(say(()=>{controller.abort(new Error('stop'));return wave();}),/stop/);
  assert.deepEqual(await readdir(cache),[]);
});
test('trim only old announcement entries and enforce both the file and byte budgets',async t=>{
  for(const size of [1,1100000]){
    const cache=await scratch(t),signal=new AbortController().signal;
    await writeFile(join(cache,'other.wav'),'untouched');
    for(let i=0;i<65;i++){
      const path=join(cache,i.toString(16).padStart(64,'0')+'.wav');
      await writeFile(path,'a');if(size>1)await truncate(path,size);
    }
    const wav=wave();
    await synthesize('なまえ',signal,[],null,{cache,render:async()=>wav});
    const names=await readdir(cache);
    assert.ok(names.includes('other.wav'));
    assert.ok(names.length<=65&&(names.length-2)*size+wav.length<=64*1024*1024);
    const hit=await synthesize('なまえ',signal,[],null,{cache,render:()=>assert.fail('new file was evicted')});
    assert.ok(hit.equals(wav));
  }
});
