import {runImageWorker} from './image-worker-process.js';
import {MIRROR_UPLOAD_LIMIT} from './thread-mirror-limits.js';
export const mirrorImageInputLimit=32*1024*1024;
export const mirrorImagePixelLimit=16*1024*1024;
export const mirrorScanPixelLimit=64*1024*1024;
export const mirrorImageExit={format:20,geometry:21,animation:22,decode:23,budget:24,engine:25};
const script=new URL('../scripts/thread-mirror-image-worker.js',import.meta.url);
const formats=new Set(['png','jpeg','gif','webp','avif']);
export function mirrorImageFormat(file){
 const mime=typeof file.contentType==='string'?file.contentType.split(';')[0].trim().toLowerCase():'';
 const extension=file.name.split('.').at(-1).toLowerCase();
 const format=mime&&mime!=='application/octet-stream'?(mime.startsWith('image/')?mime.slice(6):''):extension;
 const normalized=['jpg','pjpeg','jfif'].includes(format)?'jpeg':format;
 return formats.has(normalized)?normalized:null;
}
// Check the container before handing bytes to a native decoder. libpng can read only the first frame of APNG.
function containerIssue(data,format){
 if(!Buffer.isBuffer(data)||data.length<12)return 'format';
 switch(format){
  case 'jpeg':return data.readUInt16BE(0)===0xffd8&&data[2]===0xff?null:'format';
  case 'gif':return ['GIF87a','GIF89a'].includes(data.toString('latin1',0,6))?null:'format';
  case 'webp':return data.toString('latin1',0,4)==='RIFF'&&data.toString('latin1',8,12)==='WEBP'?null:'format';
  case 'png':{
   if(data.readBigUInt64BE(0)!==0x89504e470d0a1a0an)return 'format';
   let pos=8;
   for(let n=0;n<4096&&pos+12<=data.length;n++){
    const end=pos+12+data.readUInt32BE(pos),type=data.toString('latin1',pos+4,pos+8);
    if(end>data.length)return 'format';
    if(type==='acTL')return 'animation';
    if(type==='IDAT')return null;
    pos=end;
   }
   return 'format';
  }
  case 'avif':{
   const end=data.readUInt32BE(0);
   if(data.toString('latin1',4,8)!=='ftyp'||end<16||end>data.length||end>4096)return 'format';
   let still=false;
   for(let pos=8;pos+4<=end;pos+=4){
    if(pos===12)continue; // minor version, between the major and compatible brands
    const brand=data.toString('latin1',pos,pos+4);
    if(brand==='avis')return 'animation';
    if(brand==='avif')still=true;
   }
   return still?null:'format';
  }
  default:return 'format';
 }
}
export const matchesMirrorImage=(data,format)=>containerIssue(data,format)===null;
export async function fitMirrorImage(input,format,budget,signal,onFailure){
 signal?.throwIfAborted();
 const fail=reason=>{onFailure?.(reason);return null;};
 if(!Number.isSafeInteger(budget)||budget<1||budget>MIRROR_UPLOAD_LIMIT||input.length>mirrorImageInputLimit)return fail('budget');
 const issue=containerIssue(input,format);if(issue)return fail(issue);
 try{
  const output=await runImageWorker(script,input,{args:[format,String(input.length),String(budget)],maxOutput:budget,timeoutMs:60000,signal});
  return matchesMirrorImage(output,format)?output:fail('format');
 }catch(e){
  signal?.throwIfAborted();
  const reason=Object.keys(mirrorImageExit).find(key=>mirrorImageExit[key]===e.workerExit);
  return fail(e.timedOut?'timeout':reason??'engine');
 }
}
