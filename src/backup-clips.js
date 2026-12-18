import {createHmac,randomBytes} from 'node:crypto';

// One reader session, before the playback volume/fades. Never retain the
// message or reuse a partial synthesis, a discarded prefetch or a silent post.
const lifetime=60000,limit=1024*1024,clipLimit=limit/2;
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
      if(found&&found.until>now())return {replay:found.chunks};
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
          if(!Buffer.isBuffer(wav)||!wav.length||chunks.length>=256||(size+=wav.length)>clipLimit){chunks=null;return;}
          chunks.push(wav);
        },
        complete(){complete=true;save();},
        playing(){playing=true;save();},
        dispose(){chunks=null;},
      };
    },
  };
}
