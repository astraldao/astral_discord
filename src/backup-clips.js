import {createHmac,randomBytes} from 'node:crypto';

// One reader session, before the playback volume/fades. Never retain the
// message or reuse a partial synthesis, a discarded prefetch or a silent post.
const lifetime=60000,limit=1024*1024,clipLimit=limit/2;
// Core often sends two identical channels at twice its native sample rate.
// Keep one sample only when *all four* values match exactly, including at
// chunk boundaries. Store the original header and never resample other WAVs.
function encode(wav){
  if(wav.length<52||(wav.length-44)%8||wav.toString('latin1',0,4)!=='RIFF'||wav.toString('latin1',8,16)!=='WAVEfmt '||
    wav.readUInt32LE(16)!==16||wav.readUInt16LE(20)!==1||wav.readUInt16LE(22)!==2||wav.readUInt32LE(24)!==48000||
    wav.readUInt16LE(34)!==16||wav.toString('latin1',36,40)!=='data'||wav.readUInt32LE(40)!==wav.length-44)return wav;
  const data=new DataView(wav.buffer,wav.byteOffset,wav.length);
  const packed=Buffer.allocUnsafeSlow(44+(wav.length-44)/4);
  const output=new DataView(packed.buffer);
  for(let i=44,j=44;i<wav.length;i+=8,j+=2){
    const sample=data.getUint16(i);
    if(sample!==data.getUint16(i+2)||sample!==data.getUint16(i+4)||sample!==data.getUint16(i+6))return wav;
    output.setUint16(j,sample);
  }
  wav.copy(packed,0,0,44);
  return {packed,length:packed.length};
}
function decode(chunk){
  if(Buffer.isBuffer(chunk))return chunk;
  const input=new DataView(chunk.packed.buffer);
  const wav=Buffer.allocUnsafeSlow(44+(chunk.length-44)*4),output=new DataView(wav.buffer);
  chunk.packed.copy(wav,0,0,44);
  for(let i=44,j=44;i<chunk.length;i+=2,j+=8){
    const pair=input.getUint16(i)*65537;
    output.setUint32(j,pair);output.setUint32(j+4,pair);
  }
  return wav;
}
export function createBackupClips(signal,{now=()=>performance.now(),schedule=setTimeout,cancel=clearTimeout}={}){
  const salt=randomBytes(32),clips=new Map();
  let bytes=0;
  function remove(key){
    const clip=clips.get(key);
    if(clip){cancel(clip.timer);bytes-=clip.bytes;clips.delete(key);}
  }
  signal.throwIfAborted();
  signal.addEventListener('abort',()=>{for(const key of clips.keys())remove(key);salt.fill(0);},{once:true});
  return {
    get bytes(){return bytes;},
    prepare(text){
      signal.throwIfAborted();
      const key=createHmac('sha256',salt).update(text,'utf16le').digest('base64url');
      const found=clips.get(key);
      if(found&&found.until>now())return {replay:found.chunks.map(decode)};
      if(found)remove(key);
      let chunks=[],size=0,complete=false,playing=false;
      function save(){
        if(!playing||!complete||!chunks?.length||signal.aborted)return;
        remove(key);
        while(clips.size>=8||bytes+size>limit)remove(clips.keys().next().value);
        const timer=schedule(()=>remove(key),lifetime);timer.unref?.();
        clips.set(key,{chunks,bytes:size,until:now()+lifetime,timer});bytes+=size;chunks=null;
      }
      return {
        append(wav){
          if(!chunks)return;
          if(!Buffer.isBuffer(wav)||!wav.length||chunks.length>=256||wav.length>(clipLimit-size)*4){chunks=null;return;}
          const chunk=encode(wav);
          if((size+=chunk.length)>clipLimit){chunks=null;return;}
          chunks.push(chunk);
        },
        complete(){complete=true;save();},
        playing(){playing=true;save();},
        dispose(){chunks=null;},
      };
    },
  };
}
