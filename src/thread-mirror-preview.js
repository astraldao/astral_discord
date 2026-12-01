import {inspectStaticRaster} from './static-raster-info.js';
import {mirrorImageInputLimit} from './thread-mirror-image.js';

// Discord's attachment preview uses the same attachment path and signature as its CDN.
// Build it from the verified original, never from a user-provided image or proxy URL.
function previewUrl(file){
 let url;try{url=new URL(file.url);}catch{return null;}
 const path=url.pathname.match(/^\/attachments\/(\d{17,20})\/(\d{17,20})\/[^/]+$/);
 if(url.protocol!=='https:'||!['cdn.discordapp.com','media.discordapp.net'].includes(url.hostname)||
    url.username||url.password||url.port||url.hash||url.href.length>4096||/%(?:2f|5c|00)/i.test(url.pathname)||!path||path[2]!==file.id)return null;
 const proxy=new URL(url.pathname,'https://media.discordapp.net');
 for(const key of ['ex','is','hm'])if(url.searchParams.has(key))proxy.searchParams.set(key,url.searchParams.get(key));
 return proxy;
}

export async function fitMirrorPreview({file,format,original,budget,read,signal}){
 if(!['png','jpeg'].includes(format)||budget<1)return null;
 const url=previewUrl(file);if(!url)return null;
 let source;try{source=inspectStaticRaster(original,mirrorImageInputLimit);}catch{return null;}
 if(source.mime!=='image/'+format)return null;
 // Discord reports the displayed orientation of a rotated JPEG.
 let {width,height}=source;
 if(format==='jpeg'&&file.width===height&&file.height===width)[width,height]=[height,width];
 const edge=Math.max(width,height),maxEdge=Math.min(4096,edge);
 let high=maxEdge+1,low=0,best=null;
 let side=Math.max(1,Math.min(maxEdge,Math.round(edge*Math.sqrt(budget/original.length))));
 const deadline=AbortSignal.timeout(20000),active=signal?AbortSignal.any([signal,deadline]):deadline;
 url.searchParams.set('format',format);
 for(let trial=0;trial<5&&side>low&&side<high;trial++){
  signal?.throwIfAborted();if(deadline.aborted)break;
  const w=Math.max(1,Math.round(side*width/edge)),h=Math.max(1,Math.round(side*height/edge));
  url.searchParams.set('width',String(w));url.searchParams.set('height',String(h));
  let bytes=null;
  try{
   bytes=await read(url.href,{max:budget,signal:active});
   if(!Buffer.isBuffer(bytes))break;
  }catch(e){
   signal?.throwIfAborted();if(e?.kind!=='fileSize')break;
  }
  if(bytes&&bytes.length<=budget){
   let result;try{result=inspectStaticRaster(bytes,budget);}catch{break;}
   // Reject error documents, flattened animations, a changed format, crop, or lost transparency.
   if(result.mime!==source.mime||source.alpha&&!result.alpha||result.width>w||result.height>h||
      Math.abs(result.width*height-result.height*width)>edge)break;
   if(w-result.width<=1&&h-result.height<=1){
    if(!best||result.width*result.height>best.area)best={bytes,area:result.width*result.height};
    low=side;
    if(side===maxEdge||bytes.length>=budget*0.995)break;
    side=high===maxEdge+1?maxEdge:Math.floor((low+high)/2);
    continue;
   }
  }
  // A provider-side dimension cap can return a smaller thumbnail. Confirm a requested size.
  high=side;
  side=low?Math.floor((low+high)/2):Math.max(1,Math.floor(side*0.7));
 }
 signal?.throwIfAborted();return best?.bytes??null;
}
