import {createHash} from 'node:crypto';
import {fitMirrorPreview} from './thread-mirror-preview.js';
import {withImageWorker} from './image-worker-process.js';
import {fitMirrorImage,mirrorImageFormat,mirrorImageInputLimit} from './thread-mirror-image.js';
import {MessageFlags} from 'discord.js';
import {BoundedBytes} from './bounded-bytes.js';
import {ServerNetworkError} from './server-network-store.js';
import {MIRROR_UPLOAD_LIMIT,postLimits,imageLimits,imageDiagnosis} from './thread-mirror-limits.js';
export {MIRROR_UPLOAD_LIMIT};
export class MirrorMediaLimitError extends ServerNetworkError {
 constructor(kind,message,amount,diagnosis){super(postLimits[kind]??imageLimits[kind]);this.kind=kind;this.post=message?.id;this.channel=message?.channelId;this.amount=amount;this.diagnosis=diagnosis;}
}
const values=x=>[...(x?.values?.()??[])];
const localUrl=(url,message)=>{const a=values(message.attachments).find(a=>[a.url,a.proxyURL].some(x=>x&&String(x).split('?')[0]===String(url).split('?')[0]));return a?`attachment://${a.name}`:url;};
const image=(x,message)=>x?.url?{url:localUrl(x.url,message)}:undefined;
// Only writable rich-embed fields. Provider/proxy dimensions are Discord-generated.
export function mirrorEmbeds(message){return (message.embeds??[]).filter(e=>!e.type||e.type==='rich').map(value=>{const e=value.toJSON?.()??value,result={};for(const key of ['title','description','url','timestamp','color'])if(e[key]!==undefined&&e[key]!==null)result[key]=e[key];if(e.author)result.author={name:e.author.name,...(e.author.url?{url:e.author.url}:{}),...(e.author.icon_url?{icon_url:e.author.icon_url}:{})};if(e.footer)result.footer={text:e.footer.text,...(e.footer.icon_url?{icon_url:e.footer.icon_url}:{})};if(e.fields?.length)result.fields=e.fields.map(f=>({name:f.name,value:f.value,inline:!!f.inline}));if(e.image?.url)result.image=image(e.image,message);if(e.thumbnail?.url)result.thumbnail=image(e.thumbnail,message);return result;});}
export function mirrorPost(message){
 const content=typeof message.content==='string'?message.content:'';
 if(content.length>2000)throw new MirrorMediaLimitError('body',message,content.length);
 if(message.poll||message.stickers?.size||message.flags?.has?.(MessageFlags.IsComponentsV2)||message.components?.length)throw new ServerNetworkError('投票・スタンプ・操作部品を含む投稿は、そのまま再現できないため停止します。');
 const embeds=mirrorEmbeds(message);if(embeds.length>10)throw new MirrorMediaLimitError('embeds',message,embeds.length);
 return {content:content||null,embeds,attachments:[],allowedMentions:{parse:[],repliedUser:false},components:[],flags:message.flags?.has?.(MessageFlags.SuppressEmbeds)?MessageFlags.SuppressEmbeds:0};
}
export const mirrorPostHash=message=>createHash('sha256').update(JSON.stringify({post:mirrorPost(message),attachments:values(message.attachments).map(a=>({id:a.id,name:a.name,size:a.size,description:a.description??null,spoiler:!!a.spoiler}))})).digest('hex');
export async function readMirrorAttachment(url,{fetcher=fetch,max=MIRROR_UPLOAD_LIMIT,signal}={}){
 let u;try{u=new URL(url);}catch{throw new ServerNetworkError('添付ファイルのDiscord URLを確認してください。');}
 if(u.protocol!=='https:'||!['cdn.discordapp.com','media.discordapp.net'].includes(u.hostname)||u.port||u.username||u.password||u.hash||u.href.length>4096||!/^\/attachments\/\d{17,20}\/\d{17,20}\/[^/]+$/.test(u.pathname)||/\.(?:\.|%2e)(?:\/|$)/i.test(u.pathname))throw new ServerNetworkError('添付ファイルのDiscord URLを確認してください。');
 const collector=new BoundedBytes(max),timeout=AbortSignal.timeout(15000);let reader;
 try{const response=await fetcher(u,{redirect:'error',signal:signal?AbortSignal.any([signal,timeout]):timeout});if(!response.ok||!response.body){await response.body?.cancel().catch(()=>{});throw new ServerNetworkError('添付ファイルを取得できません。元の投稿を確認してください。');}const declared=response.headers.get('content-length');if(declared&&(!/^\d+$/.test(declared)||Number(declared)>max)){await response.body.cancel().catch(()=>{});throw new MirrorMediaLimitError('fileSize');}reader=response.body.getReader();for(;;){const {value,done}=await reader.read();if(done)break;if(value.byteLength>max-collector.length)throw new MirrorMediaLimitError('fileSize');collector.append(value);}if(declared&&collector.length!==Number(declared))throw new ServerNetworkError('添付ファイルの受信が完了していません。');return collector.finish();}catch(e){if(e instanceof ServerNetworkError)throw e;throw new ServerNetworkError('添付ファイルを取得できません。通信と元の投稿を確認してください。');}finally{collector.dispose();if(reader){await reader.cancel().catch(()=>{});reader.releaseLock();}}
}
async function readOriginal(file,message,read,signal){
 signal?.throwIfAborted();
 let bytes;
 try{bytes=await read(file.url,{max:Math.max(1,file.size),signal});}
 catch(e){if(e instanceof MirrorMediaLimitError)throw new MirrorMediaLimitError('fileSize',message);throw e;}
 if(!Buffer.isBuffer(bytes)||bytes.length!==file.size)throw new MirrorMediaLimitError('fileSize',message);
 return bytes;
}
const upload=(file,bytes)=>({attachment:bytes,name:file.name,description:file.description??undefined});

function fitAttachments(attachments,message,max,total,read,fitImage,signal){
 const items=attachments.map((file,i)=>({file,index:i+1,format:mirrorImageFormat(file),bytes:null}));
 let images=items.filter(item=>item.format&&item.file.size).sort((a,b)=>a.file.size-b.file.size);
 let reserved=total-images.reduce((n,item)=>n+item.file.size,0);
 if(reserved>=max)throw new MirrorMediaLimitError('bytes',message,total);
 const oversized=images.find(item=>item.file.size>mirrorImageInputLimit);
 if(oversized)throw new MirrorMediaLimitError('imageInput',message,total);
 const fetchFile=async file=>{
  try{return await readOriginal(file,message,read,signal);}
  catch(e){signal?.throwIfAborted();if(e instanceof MirrorMediaLimitError)throw e;throw new MirrorMediaLimitError('imageRead',message,total);}
 };
 async function fit(item,original,budget){
  if(budget<1)return null;
  if(!item.preview){
   item.reason='budget';
   const encoded=await fitImage(original,item.format,budget,signal,reason=>{item.reason=reason;});
   if(encoded)return encoded;
  }
  if(!['geometry','decode','engine','timeout','budget'].includes(item.reason))return null;
  const preview=await fitMirrorPreview({file:item.file,format:item.format,original,budget,read,signal});
  if(preview)item.preview=true;
  return preview;
 }
 return withImageWorker(async()=>{
  // Give smaller originals their full size. Each subsequent image can use bytes the earlier ones saved.
  // If a format cannot be re-encoded (e.g. APNG), reserve its original and redistribute the budget.
  for(;;){
   let left=max-reserved,unconvertible=null;
   for(const [i,item] of images.entries()){
    const {file}=item,budget=Math.floor(left/(images.length-i));
    if(file.size<=budget){item.bytes=null;left-=file.size;continue;}
    if(!item.bytes||item.bytes.length>budget||item.budget<budget){
     const original=await fetchFile(file);
     const fitted=await fit(item,original,budget);
     if(!Buffer.isBuffer(fitted)||!fitted.length||fitted.length>budget){
      reserved+=file.size;
      if(reserved>=max)throw new MirrorMediaLimitError('imageFit',message,total,imageDiagnosis(item.reason??'budget',item.format,item.index,file));
      item.bytes=original;unconvertible=item;break;
     }
     item.bytes=fitted;item.budget=budget;
    }
    left-=item.bytes.length;
   }
   if(!unconvertible)break;
   images=images.filter(item=>item!==unconvertible);
  }
  // Spend spare capacity on earlier images too, restoring originals first.
  const converted=images.filter(item=>item.bytes).sort((a,b)=>(a.file.size-a.bytes.length)-(b.file.size-b.bytes.length));
  let spare=max-items.reduce((n,item)=>n+(item.bytes?.length??item.file.size),0);
  for(const item of converted){
   const budget=Math.min(item.file.size,item.bytes.length+spare),restore=budget===item.file.size;
   if(!restore&&budget-item.budget<=max*0.005)continue;
   let original;
   try{original=await fetchFile(item.file);}
   catch(e){if(e.kind==='imageRead')continue;throw e;} // The first encoding already fits.
   const better=restore?original:await fit(item,original,budget);
   if(Buffer.isBuffer(better)&&better.length&&better.length<=budget){
    spare+=item.bytes.length-better.length;item.bytes=better;
   }
  }
  const files=[];
  for(const {file,bytes} of items)files.push(upload(file,bytes??await fetchFile(file)));
  return files;
 },signal);
}
export async function prepareMirrorPost(message,{read=readMirrorAttachment,max=MIRROR_UPLOAD_LIMIT,fitImage=fitMirrorImage,signal}={}){
 const post=mirrorPost(message),attachments=values(message.attachments);
 if(!Number.isSafeInteger(max)||max<1||max>MIRROR_UPLOAD_LIMIT)throw new ServerNetworkError('同期添付の容量設定を確認してください。');
 if(attachments.length>10)throw new MirrorMediaLimitError('files',message,attachments.length);
 let total=0;
 for(const a of attachments){
  if(!Number.isSafeInteger(a.size)||a.size<0)throw new MirrorMediaLimitError('fileSize',message);
  if(typeof a.name!=='string'||!a.name.length||a.name.length>255||/[\u0000\r\n/\\]/u.test(a.name))throw new ServerNetworkError('添付ファイル名をそのまま再現できません。');
  total+=a.size;
 }
 if(!Number.isSafeInteger(total))throw new MirrorMediaLimitError('bytes',message);
 if(!post.content&&!post.embeds.length&&!attachments.length)throw new ServerNetworkError('この投稿は本文・添付・再現可能な埋め込みがないため同期できません。');
 if(total>max)post.files=await fitAttachments(attachments,message,max,total,read,fitImage,signal);
 else{
  post.files=[];
  for(const file of attachments)post.files.push(upload(file,await readOriginal(file,message,read,signal)));
 }
 return post;
}
// Recovery can verify the acknowledged encoder output even after a codec upgrade.
export function mirrorFileDigest(files){
 const entries=files.map(f=>[f.name,f.description??null,f.attachment.length,createHash('sha256').update(f.attachment).digest('hex')]);
 return createHash('sha256').update(JSON.stringify(entries)).digest('hex');
}
export async function mirrorPostMatches(actual,wanted,{read=readMirrorAttachment,fileDigest,signal}={}){
 if(actual.content!==(wanted.content??'')||JSON.stringify(mirrorEmbeds(actual))!==JSON.stringify(wanted.embeds)||!!actual.flags?.has?.(MessageFlags.SuppressEmbeds)!==!!(Number(wanted.flags)&MessageFlags.SuppressEmbeds))return false;
 const attachments=values(actual.attachments);
 if(fileDigest){
  if(attachments.length>10||attachments.some(f=>!Number.isSafeInteger(f.size)||f.size<0)||attachments.reduce((n,f)=>n+f.size,0)>MIRROR_UPLOAD_LIMIT)return false;
  const published=await prepareMirrorPost(actual,{read,signal});
  return mirrorFileDigest(published.files)===fileDigest;
 }
 const files=wanted.files??[];if(attachments.length!==files.length)return false;
 for(let n=0;n<files.length;n++){const a=attachments[n],f=files[n];if(a.name!==f.name||a.size!==f.attachment.length||(a.description??'')!==(f.description??''))return false;const received=await read(a.url,{max:Math.max(1,a.size),signal});if(!Buffer.isBuffer(received)||!received.equals(f.attachment))return false;}return true;
}
