import {isNetworkCode} from './server-network-codes.js';
import {validMirrorLimits,updateImageIssues} from './thread-mirror-limits.js';
import {isCopyStep} from './server-copy-steps.js';
import {mkdir,readFile,writeFile,rename,unlink} from 'node:fs/promises';
import {dirname} from 'node:path';
import {randomUUID} from 'node:crypto';
export class ServerNetworkError extends Error {}
export const networkMessage=e=>e instanceof ServerNetworkError?e.message:'処理結果を確認できませんでした。状態を確認してください。自動で再実行はしません。';
export const snowflake=value=>typeof value==='string'&&/^\d{17,20}$/.test(value);
const key=value=>typeof value==='string'&&/^[a-f0-9-]{12,36}$/.test(value);
const states=new Set(['active','paused','copying','complete','stopped','uncertain']);
const codes=new Set(['READY','MANUAL','RESTART','LIMIT','PERMISSION','SOURCE_MISSING','API_UNKNOWN','STORAGE','STOPPED','COMPLETE']);
const validMirrorOperation=op=>op===null||!!op&&['thread','message','edit','delete','metadata','tags'].includes(op.kind)&&snowflake(op.source)&&(op.fileDigest===undefined||op.kind==='edit'&&op.format==='plain'&&op.digest&&typeof op.fileDigest==='string'&&/^[a-f0-9]{64}$/.test(op.fileDigest))&&(op.kind!=='tags'||op.format==='plain'&&Array.isArray(op.tagOrder)&&op.tagOrder.length<=5&&new Set(op.tagOrder).size===op.tagOrder.length&&op.tagOrder.every(snowflake)&&Array.isArray(op.tags)&&(op.tagOrder.length===0?op.tags.length===0:op.tags.length>=1&&op.tags.length<=op.tagOrder.length&&JSON.stringify(op.tags)===JSON.stringify(op.tagOrder.toReversed().slice(0,op.tags.length))))&&(op.format===undefined&&op.token===undefined&&op.digest===undefined||op.format==='plain'&&typeof op.token==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(op.token)&&(op.digest===undefined||typeof op.digest==='string'&&/^[a-f0-9]{64}$/.test(op.digest)));
const idMap=(map,max)=>map&&typeof map==='object'&&!Array.isArray(map)&&Object.keys(map).length<=max&&Object.entries(map).every(([a,b])=>snowflake(a)&&snowflake(b));
const validTagOrders=l=>l.tagOrders===undefined||!!l.tagOrders&&typeof l.tagOrders==='object'&&!Array.isArray(l.tagOrders)&&Object.keys(l.tagOrders).length<=200&&Object.entries(l.tagOrders).every(([id,order])=>Object.hasOwn(l.threads,id)&&Array.isArray(order)&&order.length<=5&&new Set(order).size===order.length&&order.every(snowflake));
function validReview(c){const r=c.review;if(r===undefined)return true;if(!r||typeof r!=='object'||Array.isArray(r)||c.mode!=='replace'||c.state!=='stopped'||c.operation!==null||!Number.isSafeInteger(r.at)||r.at<0||['channels','tags','emojis','stickers','sounds','moderation'].some(k=>Object.keys(c[k]??{}).length))return false;
 if(r.step==='reset-onboarding')return Object.keys(r).every(k=>['step','at'].includes(k))&&c.staging===null&&(c.completed===undefined||c.completed===0);
 if(r.step==='role-order')return Object.keys(r).every(k=>['step','at'].includes(k))&&c.lastFailure?.step==='role-order'&&c.lastFailure.code==='DISCORD_50013';
 if(r.step==='reset-channel')return Object.keys(r).every(k=>['step','channel','at'].includes(k))&&snowflake(r.channel)&&c.lastFailure?.step==='reset-channel'&&c.lastFailure.code==='DISCORD_50074';
 return r.step==='reset-automod'&&Object.keys(r).every(k=>['step','rule','at'].includes(k))&&snowflake(r.rule);
}
export function validateNetwork(d){
 if(!d||d.version!==1||!snowflake(d.primary)||(d.sub!==null&&(!snowflake(d.sub)||d.sub===d.primary))||!Array.isArray(d.links)||d.links.length>8||!Array.isArray(d.copies)||d.copies.length>10)throw new ServerNetworkError('サーバー連携の保存形式を確認してください。');
 const ids=new Set(),sources=new Set(),targets=new Set();
 for(const l of d.links){if(!l||!key(l.id)||ids.has(l.id)||!snowflake(l.owner)||!snowflake(l.source)||!snowflake(l.target)||sources.has(l.source)||targets.has(l.target)||!states.has(l.state)||!codes.has(l.code)||!idMap(l.threads,200)||!idMap(l.messages,2000)||!idMap(l.messageThreads,2000)||!idMap(l.tags,20)||l.source===l.target||!Number.isSafeInteger(l.revision)||l.revision<0||!Number.isSafeInteger(l.at)||l.at<0||!validMirrorOperation(l.operation)||!validTagOrders(l)||!validMirrorLimits(l,snowflake)||l.postHashes!==undefined&&(!l.postHashes||typeof l.postHashes!=='object'||Array.isArray(l.postHashes)||Object.keys(l.postHashes).length>2000||Object.entries(l.postHashes).some(([id,hash])=>!Object.hasOwn(l.messages,id)||typeof hash!=='string'||!(/^[a-f0-9]{64}$/).test(hash))))throw new ServerNetworkError('スレッド連携の保存形式を確認してください。');ids.add(l.id);sources.add(l.source);targets.add(l.target);}
 for(const c of d.copies){if(!c||!key(c.id)||ids.has(c.id)||!snowflake(c.owner)||c.source!==d.primary||c.target!==d.sub||!states.has(c.state)||!codes.has(c.code)||c.mode!==undefined&&!['add','replace'].includes(c.mode)||c.staging!==undefined&&c.staging!==null&&!snowflake(c.staging)||c.completed!==undefined&&(!Number.isSafeInteger(c.completed)||c.completed<0||c.completed>50000)||c.lastFailure!==undefined&&c.lastFailure!==null&&(!c.lastFailure||typeof c.lastFailure!=='object'||Array.isArray(c.lastFailure)||Object.keys(c.lastFailure).some(k=>!['step','code','at'].includes(k))||!isCopyStep(c.lastFailure.step)||!isNetworkCode(c.lastFailure.code)||!Number.isSafeInteger(c.lastFailure.at)||c.lastFailure.at<0)||!validReview(c)||!idMap(c.roles,250)||!idMap(c.channels,500)||!idMap(c.tags,10000)||!idMap(c.emojis,2500)||!idMap(c.stickers,100)||!idMap(c.sounds,250)||!idMap(c.moderation,100)||!Number.isSafeInteger(c.at)||c.at<0||c.operation!==null&&(!c.operation||typeof c.operation!=='string'||c.operation.length>80))throw new ServerNetworkError('コピー記録の保存形式を確認してください。');ids.add(c.id);}
 return d;
}
export class ServerNetworkStore {
 constructor(path,primary){this.path=path;this.value=validateNetwork({version:1,primary,sub:null,links:[],copies:[]});this.tail=Promise.resolve();}
 get(){return structuredClone(this.value);}
 get primary(){return this.value.primary;}
 get sub(){return this.value.sub;}
 copyRecords(){return structuredClone(this.value.copies);}
 // The panel never needs the post mappings, digests, tag orders or queued message IDs.
 panelLinks(selected){
  return this.value.links.map(l=>{
   const {id,source,target,state,code,at,limit,operation}=l;
   const item={id,source,target,state,code,at,limit,heldCount:Object.keys(l.held??{}).length,
    operation:operation?{kind:operation.kind,source:operation.source}:null};
   if(id!==selected)return item;
   const held=Object.values(l.held??{}).map(({channel,post,kind,amount,unavailable})=>({channel,post,kind,amount,unavailable}));
   return {...item,held,threadCount:Object.keys(l.threads).length,messageCount:Object.keys(l.messages).length,
    imageIssues:structuredClone(l.imageIssues),imageDiagnostics:structuredClone(l.imageDiagnostics)};
  });
 }
 mirrorRoutes(){
  return this.value.links.map(({id,source,target,state,revision,threads,held})=>({
   id,source,target,state,revision,tracksThread:threadId=>Object.hasOwn(threads,threadId)||!!held&&Object.hasOwn(held,threadId),
  }));
 }
 // Each mirror owns its read copies. A successful save or load replaces the record used as the key.
 mirrorLinkReader(){
  const snapshots=new WeakMap();
  return id=>{
   const link=this.value.links.find(l=>l.id===id);
   if(!link)return;
   if(!snapshots.has(link))snapshots.set(link,structuredClone(link));
   return snapshots.get(link);
  };
 }
 async load(){try{const d=validateNetwork(JSON.parse(await readFile(this.path,'utf8')));if(d.primary!==this.value.primary)throw new ServerNetworkError('GUILD_IDと連携元が一致しません。設定を確認してください。');this.value=d;}catch(e){if(e.code!=='ENOENT')throw e;}return this;}
 update(change,check=()=>{},{snapshot=true}={}){
  const run=this.tail.then(async()=>{
   await check();
   const draft=this.get();
   await change(draft);validateNetwork(draft);
   const temp=`${this.path}.${randomUUID()}.tmp`;
   try{
    if(this.path){
     await mkdir(dirname(this.path),{recursive:true,mode:0o700});
     await writeFile(temp,JSON.stringify(draft)+'\n',{mode:0o600,flag:'wx'});
    }
    await check();
    if(this.path)await rename(temp,this.path);
    this.value=draft;
    if(snapshot)return this.get();
   }catch(error){
    if(error instanceof ServerNetworkError)throw error;
    throw new ServerNetworkError('連携状態を保存できませんでした。処理を止め、Discord側の結果を確認してください。');
   }finally{if(this.path)await unlink(temp).catch(()=>{});}
  });
  this.tail=run.catch(()=>{});return run;
 }
 async recover(){return this.update(d=>{for(const l of d.links){updateImageIssues(l);if(l.operation||l.state==='active'){l.state=l.operation?'paused':'active';l.code=l.operation?'API_UNKNOWN':'RESTART';l.revision++;}}for(const c of d.copies)if(c.state==='copying'){c.state=c.operation?'uncertain':'stopped';c.code=c.operation?'API_UNKNOWN':'RESTART';}});}
}
