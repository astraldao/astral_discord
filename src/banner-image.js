import {inspectStaticRaster} from './static-raster-info.js';
import {BoundedBytes} from './bounded-bytes.js';
export const MAX_BANNER_BYTES=4*1024*1024;
export function bannerImageInfo(buffer){
 if(!Buffer.isBuffer(buffer)||!buffer.length||buffer.length>MAX_BANNER_BYTES)throw new Error('画像は4MiB以内でアップロードしてください。');
 const {width,height,extension,mime}=inspectStaticRaster(buffer,MAX_BANNER_BYTES);
 if(width>8192||height>8192||width*height>16*1024*1024)throw new Error('画像は縦横8192px以内、合計1600万画素程度までにしてください。');
 return {width,height,extension,mime};
}
export async function readBannerAttachment(attachment,{fetcher=fetch,signal}={}){
  signal?.throwIfAborted();
  if(!attachment||!Number.isInteger(attachment.size)||attachment.size<1||attachment.size>MAX_BANNER_BYTES)throw new Error('PNGまたはJPEGの画像を1枚、4MiB以内で選んでください。');
  let url;try{url=new URL(attachment.url);}catch{throw new Error('画像をもう一度アップロードしてください。');}
  const path=url.pathname.match(/^\/(?:ephemeral-)?attachments\/(\d{17,20})\/(\d{17,20})\/[^/]+$/);
  if(url.protocol!=='https:'||url.hostname!=='cdn.discordapp.com'||url.port||url.username||url.password||url.hash||!path||path[2]!==attachment.id)throw new Error('Discordへアップロードした画像を選んでください。');
  const timeout=AbortSignal.timeout(10000),abort=signal?AbortSignal.any([signal,timeout]):timeout;
  let response;
  try{response=await fetcher(url.href,{redirect:'error',signal:abort});}catch{throw new Error('画像を取得できませんでした。もう一度アップロードしてください。');}
  if(!response.ok||!response.body){if(response.body)await response.body.cancel().catch(()=>{});throw new Error('画像を取得できませんでした。もう一度アップロードしてください。');}
  const advertised=Number(response.headers.get('content-length'));
  if(advertised>MAX_BANNER_BYTES){await response.body.cancel().catch(()=>{});throw new Error('画像は4MiB以内でアップロードしてください。');}
  const reader=response.body.getReader(),bytes=new BoundedBytes(MAX_BANNER_BYTES);let buffer;
  try{while(true){abort.throwIfAborted();const {done,value}=await reader.read();abort.throwIfAborted();if(done)break;bytes.append(value);}buffer=bytes.finish();}
  catch(error){throw new Error(error?.code==='RESPONSE_LIMIT'?'画像は4MiB以内でアップロードしてください。':'画像を最後まで取得できませんでした。もう一度アップロードしてください。');}
  finally{bytes.dispose();await reader.cancel().catch(()=>{});reader.releaseLock();}
  return {buffer,...bannerImageInfo(buffer)};
}
