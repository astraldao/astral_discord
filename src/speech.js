import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readdir,lstat,unlink} from 'node:fs/promises';
import {readBoundedFile,replacePrivateFile} from './private-file.js';
import {voicePython,voiceEnvironment} from './voice-environment.js';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {personalReading as validatePersonalReading} from './personal-readings.js';
import {readingFor} from './readings.js';
export function announcementText(name,words=[],personalReading=null) {
  const clean=String(name).normalize('NFKC').replace(/https?:\/\/\S+/g,'').replace(/[^\p{L}\p{N} ー]/gu,' ').replace(/\s+/g,' ').trim().slice(0,32);
  const reading=personalReading===null?readingFor(clean,words):validatePersonalReading(personalReading);
  return `${reading ? reading+'さん' : '新しい方'}が、まもなく参加するのだ。`;
}
export function wavPcm(wav) {
  if(!Buffer.isBuffer(wav) || wav.length<44 || wav.toString('ascii',0,4)!=='RIFF' || wav.toString('ascii',8,12)!=='WAVE')throw new Error('音声データがWAVではありません。');
  let fmt,data;
  for(let offset=12;offset+8<=wav.length;) {
    const type=wav.toString('ascii',offset,offset+4),size=wav.readUInt32LE(offset+4),start=offset+8;
    if(start+size>wav.length)throw new Error('音声データが途中で切れています。');
    if(type==='fmt ')fmt=wav.subarray(start,start+size);
    if(type==='data')data=wav.subarray(start,start+size);
    offset=start+size+(size%2);
  }
  if(!fmt || fmt.length<16 || fmt.readUInt16LE(0)!==1 || fmt.readUInt16LE(2)!==2 || fmt.readUInt32LE(4)!==48000 || fmt.readUInt16LE(14)!==16 || !data || data.length%4 || !data.length || data.length>48000*4*20)throw new Error('48kHz・ステレオPCM16bit・20秒以内の音声が必要です。');
  return data;
}
// One fixed-size lookup for the current gain only. It contains no voice data.
let currentVolume,levels;
function sampleLevels(volume){
  if(currentVolume!==volume){
    levels??=new Int16Array(65536);
    const gain=volume/100;
    for(let i=-32768;i<=32767;i++)levels[i+32768]=Math.round(Math.max(-10000,Math.min(10000,i*gain)));
    currentVolume=volume;
  }
  return levels;
}
export function gentlePcm(wav,volume=30,{fadeMs=20}={}) {
  const data=wavPcm(wav);
  if(!Number.isInteger(volume) || volume<10 || volume>60)throw new Error('音量は10〜60です。');
  if(!Number.isInteger(fadeMs)||fadeMs<1||fadeMs>20)throw new Error('フェード時間が不正です。');
  const out=Buffer.allocUnsafeSlow(data.length),frames=data.length/4,fade=48*fadeMs,gain=volume/100;
  const input=new DataView(data.buffer,data.byteOffset,data.length),output=new DataView(out.buffer);
  // Very short WAVs can have overlapping fades. Keep the original cap
  // before the envelope and round only once, including for negative values.
  const edge=Math.min(fade,Math.ceil(frames/2));
  const fadeFrame=(at,ratio)=>{
    for(let offset=at*4;offset<at*4+4;offset+=2){
      const capped=Math.max(-10000,Math.min(10000,input.getInt16(offset,true)*gain));
      output.setInt16(offset,Math.round(capped*ratio),true);
    }
  };
  for(let frame=0;frame<edge;frame++){
    fadeFrame(frame,frame/fade);
    if(frames-1-frame!==frame)fadeFrame(frames-1-frame,frame/fade);
  }
  if(frames>2*edge){
    const table=sampleLevels(volume),end=(frames-edge)*4;
    for(let i=edge*4;i<end;i+=2)output.setInt16(i,table[input.getInt16(i,true)+32768],true);
  }
  return out;
}
const maxWav=4*1024*1024,maxCache=64*1024*1024;
async function renderAnnouncement(text,signal){
  return new Promise((done,fail)=>{
    const combined=AbortSignal.any([signal,AbortSignal.timeout(60000)]);
    const child=spawn(voicePython(),[fileURLToPath(new URL('../scripts/synthesize.py',import.meta.url))],
      {signal:combined,killSignal:'SIGKILL',stdio:['pipe','pipe','ignore'],env:voiceEnvironment()});
    const chunks=[];let size=0;
    child.on('error',fail);
    child.stdin.on('error',()=>{});
    child.stdout.on('data',chunk=>{
      size+=chunk.length;
      if(size>maxWav){child.kill('SIGKILL');fail(new Error('音声が長すぎます。'));}
      else chunks.push(chunk);
    });
    child.on('close',code=>{
      if(combined.aborted){fail(new Error('音声生成がキャンセルまたはタイムアウトしました。'));return;}
      if(code!==0){fail(new Error('ローカルVOICEVOXを準備してください。'));return;}
      done(Buffer.concat(chunks));
    });
    child.stdin.end(JSON.stringify({text}));
  });
}

async function trimAnnouncements(cache,keep){
  const files=(await readdir(cache)).filter(x=>/^[a-f0-9]{64}\.wav$/.test(x));
  if(files.length<=maxCache/maxWav)return;
  const entries=[];
  for(let start=0;start<files.length;start+=8){
    await Promise.all(files.slice(start,start+8).map(async name=>{
      const path=resolve(cache,name),info=await lstat(path).catch(()=>null);
      if(info?.isFile())entries.push({path,time:info.mtimeMs,size:info.size});
    }));
  }
  let bytes=entries.reduce((n,x)=>n+x.size,0),count=entries.length;
  entries.sort((a,b)=>a.time-b.time);
  for(const item of entries){
    if(count<=64&&bytes<=maxCache)break;
    if(item.path===keep)continue;
    await unlink(item.path).catch(()=>{});
    bytes-=item.size;count--;
  }
}

// Only voice-entry announcements use this disk cache. Backup speech stays
// session-local. Missing or read-only storage must never silence a valid WAV.
export async function synthesize(name,signal,words=[],personalReading=null,{cache=resolve('data/voice-cache'),render=renderAnnouncement}={}) {
  signal.throwIfAborted();
  const text=announcementText(name,words,personalReading),hash=createHash('sha256').update('zundamon-dictionaries-v2:'+text).digest('hex');
  const file=resolve(cache,`${hash}.wav`);
  try{
    const wav=await readBoundedFile(file,maxWav);
    wavPcm(wav);signal.throwIfAborted();return wav;
  }catch{signal.throwIfAborted();}
  const wav=await render(text,signal);
  signal.throwIfAborted();
  if(wav?.length>maxWav)throw new Error('音声が長すぎます。');
  wavPcm(wav);
  try{
    await replacePrivateFile(file,wav,()=>signal.throwIfAborted());
    await trimAnnouncements(cache,file);
  }catch{/* Cache maintenance is best effort. Never log file names or text. */}
  signal.throwIfAborted();
  return wav;
}
