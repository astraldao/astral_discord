import {mirrorTagOrder,mirrorTagStages,sameMirrorTags,validMirrorTagIntent} from './thread-mirror-tags.js';
import {randomUUID} from 'node:crypto';
import {AuditLogEvent} from 'discord.js';
import {mirrorPost,mirrorPostHash,prepareMirrorPost,mirrorPostMatches,mirrorFileDigest,MirrorMediaLimitError} from './thread-mirror-post.js';
import {legacyMirrorPost,legacyThreadName} from './thread-mirror-legacy.js';
import {ChannelType as C,PermissionFlagsBits as P} from 'discord.js';
import {heldThreadLimit,heldPostLimit,linkLimits,imageLimits,updateImageIssues} from './thread-mirror-limits.js';
import {ServerNetworkError,snowflake} from './server-network-store.js';
class MirrorLinkLimitError extends ServerNetworkError {
 constructor(kind){super(linkLimits[kind]);this.kind=kind;}
}
const types=new Set([C.GuildText,C.GuildAnnouncement,C.GuildForum,C.GuildMedia]);
const values=x=>[...(x?.values?.()??[])];
export const mirrorThreadName=t=>String(t.name);
export {mirrorPost};
export async function inspectMirror(source,target,sourceId,targetId){
 const [a,b]=await Promise.all([source.channels.fetch(sourceId,{force:true}),target.channels.fetch(targetId,{force:true})]);
 if(!a||!b||a.guildId!==source.id||b.guildId!==target.id||!types.has(a.type)||a.type!==b.type)throw new ServerNetworkError('両サーバーから同じ種類のテキスト/アナウンス/フォーラム/メディアを選んでください。');
 const tags={};for(const tag of a.availableTags??[]){const matches=(b.availableTags??[]).filter(x=>x.name===tag.name&&x.moderated===tag.moderated);if(matches.length!==1)throw new ServerNetworkError('コピー先に同名・同じ要承認設定のタグが必要です。タグを揃えてください。');tags[tag.id]=matches[0].id;}
 return {source:a,target:b,tags};
}
export function createThreadMirror({client,store,authority,activity=()=>()=>{},enabled=()=>true,readAttachment}){
 const primary=store.primary,tails=new Map(),pending=new Map(),overflow=new Map(),scheduled=new Map();let closed=false;
 const shutdown=new AbortController();
 const freeze=()=>{closed=true;shutdown.abort();};
 const get=store.mirrorLinkReader();
 const pause=(id,code,limit,rev)=>store.update(d=>{
  const l=d.links.find(l=>l.id===id);
  if(!l||rev!==undefined&&(l.state!=='active'||l.revision!==rev))return;
  l.state='paused';l.code=code;l.revision++;l.at=Date.now();
  if(limit)l.limit=limit;else delete l.limit;
 });
 const active=(id,rev)=>{const l=get(id);if(closed||!enabled()||l?.state!=='active'||l.revision!==rev)throw new ServerNetworkError('同期設定が変わりました。');return l;};
 const guard=async(id,rev)=>{
  const l=active(id,rev),{source,target}=await authority(l.owner);
  const pair=await inspectMirror(source,target,l.source,l.target);
  return {l:active(id,rev),...pair};
 };
 const modify=(id,fn,check=()=>{})=>store.update(d=>{const l=d.links.find(l=>l.id===id);if(!l)throw new ServerNetworkError('同期設定がありません。');fn(l);},check,{snapshot:false});
 const prepare=message=>prepareMirrorPost(message,{read:readAttachment,signal:shutdown.signal});
 const readable=async(thread,owner)=>{const [actor,bot]=await Promise.all([thread.guild.members.fetch({user:owner,force:true}),thread.guild.members.fetchMe({force:true})]);if(!thread.permissionsFor(actor)?.has([P.ViewChannel,P.ReadMessageHistory])||!thread.permissionsFor(bot)?.has([P.ViewChannel,P.ReadMessageHistory]))throw new ServerNetworkError('元スレッドを閲覧できません。');};
 async function write(id,rev,kind,source,operation,record=()=>{},verify=()=>{},digest,intentFields){
  const intent={kind,source,format:'plain',token:randomUUID(),...(digest?{digest}:{}),...(intentFields??{})};
  await modify(id,l=>{if(l.operation)throw new ServerNetworkError('前の処理の結果が不明です。');l.operation=intent;},async()=>{await guard(id,rev);await verify();});
  const current=get(id);if(closed||!enabled()||current?.state!=='active'||current.revision!==rev)throw new ServerNetworkError('同期設定が変わりました。');await guard(id,rev);await verify();const latest=get(id);if(closed||!enabled()||latest?.state!=='active'||latest.revision!==rev)throw new ServerNetworkError('同期設定が変わりました。');const result=await operation(intent);
  // Recording an acknowledged write must survive a concurrent pause; never send it twice.
  await modify(id,l=>{record(l,result);l.operation=null;l.at=Date.now();});return result;
 }
 async function destination(l,target,sourceId){const dest=await target.guild.channels.fetch(l.threads[sourceId],{force:true});if(!dest||dest.parentId!==l.target||dest.guildId!==target.guildId||dest.ownerId!==client.user.id)throw new ServerNetworkError('同期先スレッドの所属と作成者を確認してください。');return dest;}
 async function ownMessage(dest,id){const m=await dest.messages.fetch({message:id,force:true,cache:false});if(m.author.id!==client.user.id)throw new ServerNetworkError('Bot自身の同期投稿以外は操作しません。');return m;}
 async function syncTags(id,rev,sourceThread,dest,seeded=false){
  const l=get(id),order=mirrorTagOrder(sourceThread,l.tags),current=dest.appliedTags??[];
  if(!order.length&&!current.length||JSON.stringify(l.tagOrders?.[sourceThread.id])===JSON.stringify(order)&&sameMirrorTags(current,order))return;
  const stages=mirrorTagStages(order);for(let n=seeded?1:0;n<stages.length;n++){const tags=stages[n];await write(id,rev,'tags',sourceThread.id,()=>dest.edit({appliedTags:[...tags],reason:'同期元の順を末尾から1件ずつ反映'}),record=>{if(n===stages.length-1)(record.tagOrders??={})[sourceThread.id]=[...order];},()=>readable(sourceThread,l.owner),undefined,{tagOrder:order,tags});}
 }
 async function ensureThread(id,rev,sourceThread){
  let {l,target}=await guard(id,rev);if(l.threads[sourceThread.id])return destination(l,target,sourceThread.id);
  if([C.GuildForum,C.GuildMedia].includes(target.type)&&Object.keys(l.messages).length>=2000)throw new MirrorLinkLimitError('messages');
  if(Object.keys(l.threads).length>=200)throw new MirrorLinkLimitError('threads');
  const t=await sourceThread.fetch(true);if(t.type===C.PrivateThread||t.parentId!==l.source)throw new ServerNetworkError('公開スレッド以外は同期しません。');
  await readable(t,l.owner);
  const appliedTags=mirrorTagOrder(t,l.tags);
  const options={name:mirrorThreadName(t),autoArchiveDuration:t.autoArchiveDuration,rateLimitPerUser:t.rateLimitPerUser??0,reason:'管理者設定による片方向同期'};
  if([C.GuildForum,C.GuildMedia].includes(target.type)){const first=await t.fetchStarterMessage({force:true});if(!first)throw new ServerNetworkError('先頭の投稿を取得できません。');const digest=mirrorPostHash(first);options.message=await prepare(first);options.appliedTags=appliedTags.length?[appliedTags.at(-1)]:[];
   const created=await write(id,rev,'thread',t.id,intent=>target.threads.create({...options,reason:`astral-sync:${intent.token}`}),(record,created)=>{record.threads[t.id]=created.id;record.messages[first.id]=created.id;record.messageThreads[first.id]=t.id;(record.postHashes??={})[first.id]=digest;if(appliedTags.length===1)(record.tagOrders??={})[t.id]=[...appliedTags];},()=>readable(t,l.owner),digest);await syncTags(id,rev,t,created,true);return created;
  }
  options.type=target.type===C.GuildAnnouncement?C.AnnouncementThread:C.PublicThread;
  let first=null;try{first=await t.fetchStarterMessage({force:true,cache:false});}catch(e){if(e.code!==10008)throw e;}
  if(first&&!first.system&&Object.keys(l.messages).length>=2000)throw new MirrorLinkLimitError('messages');
  const digest=first&&!first.system?mirrorPostHash(first):null,post=digest?await prepare(first):null;
  const created=await write(id,rev,'thread',t.id,intent=>target.threads.create({...options,reason:`astral-sync:${intent.token}`}),(record,result)=>{record.threads[t.id]=result.id;},()=>readable(t,l.owner));
  if(post){await write(id,rev,'message',first.id,()=>created.send({...post,nonce:first.id,enforceNonce:true}),(record,sent)=>{record.messages[first.id]=sent.id;record.messageThreads[first.id]=t.id;(record.postHashes??={})[first.id]=digest;},()=>readable(t,l.owner),digest);}return created;
 }
 async function originalMessage(thread,id){if(id===thread.id){try{const first=await thread.fetchStarterMessage({force:true,cache:false});if(first)return first;}catch(e){if(e.code!==10008)throw e;}}return thread.messages.fetch({message:id,force:true,cache:false});}
 async function unchangedRecentPosts(id,rev,threadId,messages){
  const l=active(id,rev),confirmed=new Set();
  if(!l.threads[threadId]||l.held?.[threadId]||!l.postHashes)return confirmed;
  const candidates=[];
  for(const m of messages.values()){
   if(m.partial||m.system||m.channelId!==threadId||m.guildId!==primary||l.messageThreads[m.id]!==threadId||!l.postHashes[m.id])continue;
   try{if(mirrorPostHash(m)===l.postHashes[m.id])candidates.push(m.id);}
   catch{/* The individual post path handles limits and records holds in source order. */}
  }
  if(candidates.length<2)return confirmed;
  const {source,target}=await guard(id,rev),thread=await source.guild.channels.fetch(threadId,{force:true});
  if(!thread?.isThread?.()||thread.id!==threadId||thread.guildId!==primary||thread.parentId!==l.source||thread.type===C.PrivateThread)return confirmed;
  await readable(thread,l.owner);
  const dest=await destination(l,target,threadId);
  if(dest.archived!==thread.archived||dest.locked!==thread.locked)return confirmed;
  let page;
  try{page=await dest.messages.fetch({limit:50,cache:false});}catch{return confirmed;}
  if(active(id,rev)!==l)return confirmed;
  for(const mid of candidates){
   const copy=page.get(l.messages[mid]);
   if(copy&&!copy.partial&&copy.id===l.messages[mid]&&copy.channelId===dest.id&&copy.author?.id===client.user.id)confirmed.add(mid);
  }
  return confirmed;
 }
 async function upsert(id,rev,message,remove=false){
  if(remove&&!get(id)?.messages[message.id])return;
  let {l,source,target}=await guard(id,rev);
  const threadId=message.channelId===l.source?message.id:message.channelId;
  if(remove){if(!l.messages[message.id]||!l.threads[threadId])return;const dest=await destination(l,target,threadId);const mid=l.messages[message.id];try{await ownMessage(dest,mid);}catch(e){if(e.code!==10008)throw e;await modify(id,r=>{delete r.messages[message.id];delete r.messageThreads[message.id];if(r.postHashes)delete r.postHashes[message.id];},()=>guard(id,rev));return;}await write(id,rev,'delete',message.id,async()=>{try{return await dest.messages.delete(mid);}catch(e){if(e.code!==10008)throw e;}},record=>{delete record.messages[message.id];delete record.messageThreads[message.id];if(record.postHashes)delete record.postHashes[message.id];});return;}
  const thread=await source.guild.channels.fetch(threadId,{force:true});
  if(!thread?.isThread?.()||thread.parentId!==l.source||thread.type===C.PrivateThread)return;
  let fresh;try{fresh=await originalMessage(thread,message.id);}catch(e){if(e.code!==10008)throw e;if(l.messages[message.id])await upsert(id,rev,message,true);return;}if(fresh.system)return;
  // Check current source read permissions for every publication, not only at link time.
  await readable(thread,l.owner);
  const extra=!l.messages[fresh.id]?1:0,starter=!l.threads[thread.id]&&[C.GuildForum,C.GuildMedia].includes(target.type)&&fresh.id!==thread.id?1:0;if((extra||starter)&&Object.keys(l.messages).length+extra+starter>2000)throw new MirrorLinkLimitError('messages');
  const dest=await ensureThread(id,rev,thread);l=get(id);
  const known=l.messages[fresh.id];if(!known&&Object.keys(l.messages).length>=2000)throw new MirrorLinkLimitError('messages');
  const digest=mirrorPostHash(fresh);if(known)await ownMessage(dest,known);
  if(known&&l.postHashes?.[fresh.id]===digest){
   if(dest.archived!==thread.archived||dest.locked!==thread.locked)await write(id,rev,'metadata',thread.id,()=>dest.edit({archived:thread.archived,locked:thread.locked,reason:'同期元の状態を反映'}),undefined,()=>readable(thread,l.owner));
   return;
  }
  const post=await prepare(fresh);
  if(dest.archived||dest.locked)await write(id,rev,'metadata',thread.id,()=>dest.edit({archived:false,locked:false,reason:'同期投稿の差分反映'}),undefined,()=>readable(thread,l.owner));
  if(known){
   const compressed=values(fresh.attachments).some((file,i)=>file.size!==post.files[i].attachment.length);
   await write(id,rev,'edit',fresh.id,()=>dest.messages.edit(known,post),record=>{(record.postHashes??={})[fresh.id]=digest;},()=>readable(thread,l.owner),digest,compressed?{fileDigest:mirrorFileDigest(post.files)}:undefined);
  }
  else await write(id,rev,'message',fresh.id,()=>dest.send({...post,nonce:fresh.id,enforceNonce:true}),(record,sent)=>{record.messages[fresh.id]=sent.id;record.messageThreads[fresh.id]=thread.id;(record.postHashes??={})[fresh.id]=digest;},()=>readable(thread,l.owner),digest);
  if(thread.archived||thread.locked)await write(id,rev,'metadata',thread.id,()=>dest.edit({archived:thread.archived,locked:thread.locked,reason:'同期元の状態に戻す'}));
 }
 async function metadata(id,rev,thread,remove=false){
  const {l,target}=await guard(id,rev);if(thread.type===C.PrivateThread||thread.parentId!==l.source)return;
  if(remove){const tid=l.threads[thread.id];if(!tid)return;try{await destination(l,target,thread.id);}catch(e){if(e.code!==10003)throw e;}await write(id,rev,'delete',thread.id,async()=>{try{return await target.guild.channels.delete(tid,'同期元スレッド削除');}catch(e){if(e.code!==10003)throw e;}},record=>{delete record.threads[thread.id];if(record.tagOrders)delete record.tagOrders[thread.id];for(const [mid,sid]of Object.entries(record.messageThreads))if(sid===thread.id){delete record.messages[mid];delete record.messageThreads[mid];if(record.postHashes)delete record.postHashes[mid];}});return;}
  const fresh=await thread.fetch(true),dest=await ensureThread(id,rev,fresh);
  if([C.GuildForum,C.GuildMedia].includes(target.type))await syncTags(id,rev,fresh,dest);
  const settings={name:mirrorThreadName(fresh),archived:fresh.archived,locked:fresh.locked,rateLimitPerUser:fresh.rateLimitPerUser??0,autoArchiveDuration:fresh.autoArchiveDuration};
  if(Object.entries(settings).some(([key,value])=>dest[key]!==value))await write(id,rev,'metadata',fresh.id,()=>dest.edit({...settings,reason:'同期元の変更を反映'}),undefined,()=>readable(fresh,l.owner));
 }
 // A deterministic limit affects one source thread. Only IDs are kept so edits and deletes
 // can be re-read from Discord, including posts outside the normal catch-up window.
 async function remember(id,rev,threadId,postIds,error,remaining){
  const l=active(id,rev),previous=l.held?.[threadId];
  if(!error&&!postIds?.length)return;
  if(error&&(!snowflake(error.post)||!(error.channel===threadId||error.channel===l.source&&error.post===threadId)))throw error;
  const waiting=[...new Set([...(remaining??previous?.waiting??[]),...(error?[error.post]:[]),...(postIds??[])])];
  const detail=error&&Object.hasOwn(imageLimits,error.kind)?error.kind:undefined;
  const next=error?{kind:detail?'bytes':error.kind,post:error.post,channel:error.channel,...(error.amount!==undefined?{amount:error.amount}:{}),waiting}:{...previous,waiting};
  const sameIssue=!error||l.imageIssues?.[next.post]===detail&&JSON.stringify(l.imageDiagnostics?.[next.post])===JSON.stringify(error.diagnosis);
  if(previous&&sameIssue&&next.post===previous.post&&next.kind===previous.kind&&next.channel===previous.channel&&next.amount===previous.amount&&next.unavailable===previous.unavailable&&!remaining&&waiting.length===previous.waiting.length)return;
  const entries=Object.values(l.held??{});
  const otherPosts=entries.reduce((count,h)=>count+h.waiting.length,0)-(previous?.waiting.length??0);
  if((!previous&&entries.length>=heldThreadLimit)||otherPosts+waiting.length>heldPostLimit)throw new MirrorLinkLimitError('held');
  await modify(id,record=>{(record.held??={})[threadId]=next;if(error)updateImageIssues(record,next.post,detail,error.diagnosis);record.at=Date.now();},()=>active(id,rev));
 }
 async function processItem(id,rev,threadId,postId,operation){
  if(active(id,rev).held?.[threadId]){await remember(id,rev,threadId,postId?[postId]:[]);return false;}
  try{await operation();return true;}catch(e){
   if(!(e instanceof MirrorMediaLimitError)||get(id)?.operation)throw e;
   await remember(id,rev,threadId,postId?[postId]:[],e);return false;
  }
 }
 async function forgetHeld(id,rev,threadId){
  if(!get(id)?.held?.[threadId])return;
  await modify(id,l=>{delete l.held[threadId];if(!Object.keys(l.held).length)delete l.held;updateImageIssues(l);l.at=Date.now();},()=>active(id,rev));
 }
 async function retryHeld(id,rev,threadId){
  const {l,source}=await guard(id,rev),held=l.held?.[threadId];if(!held)return;
  let thread;try{thread=await source.guild.channels.fetch(threadId,{force:true});}catch(e){
   if(e.code!==10003)throw e;
   // A failed lookup alone does not authorize deleting a destination thread and its replies.
   if(!held.unavailable)await modify(id,record=>{record.held[threadId].unavailable=true;record.at=Date.now();},()=>active(id,rev));
   return;
  }
  if(!thread?.isThread?.()||thread.parentId!==l.source||thread.type===C.PrivateThread)throw new ServerNetworkError('保留中の元スレッドを確認してください。');
  await readable(thread,l.owner);
  const oldestFirst=held.waiting.toSorted((a,b)=>BigInt(a)<BigInt(b)?-1:1);
  let completed=0;
  try{
   for(const mid of oldestFirst){await upsert(id,rev,{id:mid,channelId:threadId});completed++;}
   await metadata(id,rev,thread);
  }catch(e){
   if(!(e instanceof MirrorMediaLimitError)||get(id)?.operation)throw e;
   await remember(id,rev,threadId,[],e,completed?oldestFirst.slice(completed):undefined);
   return;
  }
  await forgetHeld(id,rev,threadId);
 }
 function enqueue(link,operation,subject){
  if(closed||!enabled()||link?.state!=='active')return Promise.resolve();
  const key=subject&&`${link.id}/${link.revision}/${subject}`,catchup=subject==='catchup';
  if(key&&scheduled.has(key))return scheduled.get(key);
  if((pending.get(link.id)??0)>=100){
   if(!overflow.has(link.id))overflow.set(link.id,pause(link.id,'LIMIT','queue',link.revision).finally(()=>overflow.delete(link.id)));
   return overflow.get(link.id);
  }
  pending.set(link.id,(pending.get(link.id)??0)+1);
  const run=(tails.get(link.id)??Promise.resolve()).then(async()=>{
   // A queued refresh fetches the current source. Once it starts, later changes need a new turn.
   if(key&&!catchup)scheduled.delete(key);
   const current=get(link.id);if(current?.state!=='active'||current.revision!==link.revision)return;
   const finish=activity();
   try{await operation(link.revision);}catch(e){
    if(get(link.id)?.operation)await pause(link.id,'API_UNKNOWN');
    else if(closed||!enabled())await modify(link.id,l=>{if(l.state==='active'&&l.revision===link.revision){l.code='RESTART';l.revision++;}});
    else await pause(link.id,e instanceof MirrorLinkLimitError?'LIMIT':'PERMISSION',e instanceof MirrorLinkLimitError?e.kind:undefined,link.revision);
   }finally{finish();}
  }).finally(()=>{
   if(catchup)scheduled.delete(key);
   pending.set(link.id,Math.max(0,(pending.get(link.id)??1)-1));
  });
  if(key)scheduled.set(key,run);
  tails.set(link.id,run.catch(()=>{}));return run;
 }
 function forMessages(messages,remove){
  if(closed||!enabled()||!messages.some(m=>m.guildId===primary))return Promise.resolve();
  const jobs=[];
  for(const l of store.mirrorRoutes()){
   if(l.state!=='active')continue;
   const items=messages.filter(m=>m.guildId===primary&&(m.channel?.parentId===l.source||l.tracksThread(m.channelId)||m.channelId===l.source&&l.tracksThread(m.id)));
   if(!items.length)continue;
   jobs.push(enqueue(l,async rev=>{
    for(const m of items){
     const threadId=m.channelId===l.source?m.id:m.channelId;
     if(get(l.id)?.held?.[threadId]?.post===m.id)await retryHeld(l.id,rev,threadId);
     else await processItem(l.id,rev,threadId,m.id,()=>upsert(l.id,rev,m,remove));
    }
   },!remove&&items.length===1?`post/${items[0].id}`:undefined));
  }
  return Promise.all(jobs);
 }
 return {get busy(){return [...pending.values()].some(n=>n>0);},
  checking(id){
   if(!scheduled.size)return false;
   const link=store.mirrorRoutes().find(l=>l.id===id);
   return link?.state==='active'&&scheduled.has(`${id}/${link.revision}/catchup`);
  },freeze,async close(){freeze();await Promise.all([...tails.values(),...overflow.values()]);},
  message:m=>forMessages([m],false),remove:m=>forMessages([m],true),removeBulk:messages=>forMessages([...messages.values()],true),
  channelDelete:c=>Promise.all(store.mirrorRoutes().filter(l=>c.id===l.source||c.id===l.target).map(l=>pause(l.id,'SOURCE_MISSING'))),
  thread(t,remove=false){
   if(t.guildId!==primary)return Promise.resolve();
   return Promise.all(store.mirrorRoutes().filter(l=>t.parentId===l.source).map(l=>enqueue(l,async rev=>{
    if(remove){await metadata(l.id,rev,t,true);await forgetHeld(l.id,rev,t.id);}
    else await processItem(l.id,rev,t.id,undefined,()=>metadata(l.id,rev,t));
   },remove?undefined:`thread/${t.id}`)));
  },
  async pause(id){await pause(id,'MANUAL');},
  async resume(id,{background=false,check=()=>{}}={}){
   const l=get(id);
   if(!l||l.state!=='paused'||l.operation)throw new ServerNetworkError('停止状態と「送信結果を探す」を確認してください。');
   const checkState=()=>{
    if(closed||!enabled())throw new ServerNetworkError('Botの稼働状態とMessage Content Intentを確認してください。');
    if((pending.get(id)??0)>0)throw new ServerNetworkError('前の同期処理の終了後に再開してください。');
    const current=get(id);if(current?.state!=='paused'||current.revision!==l.revision||current.operation)throw new ServerNetworkError('同期設定が変わりました。状態を更新してください。');
   };
   let tags;
   const verify=async()=>{
    checkState();await check();
    const pair=await authority(l.owner),channels=await inspectMirror(pair.source,pair.target,l.source,l.target);
    if(tags&&JSON.stringify(tags)!==JSON.stringify(channels.tags))throw new ServerNetworkError('タグが変わりました。状態を更新してから再開してください。');
    tags=channels.tags;checkState();
   };
   await modify(id,x=>{x.tags=tags;x.state='active';x.code='READY';delete x.limit;x.revision++;},verify);
   const work=this.catchup(id);if(background){void work.catch(()=>{});return;}return work;
  },
  async catchup(id){return enqueue(get(id),async rev=>{const {source,l}=await guard(id,rev);
   for(const threadId of Object.keys(l.held??{}))await retryHeld(id,rev,threadId);
   const activeThreads=await source.threads.fetchActive(),archived=await source.threads.fetchArchived({type:'public',limit:20},false);const threads=[...new Map([...values(activeThreads.threads),...values(archived.threads)].filter(t=>t.parentId===l.source&&t.type!==C.PrivateThread).map(t=>[t.id,t])).values()].sort((a,b)=>BigInt(a.id)>BigInt(b.id)?-1:1).slice(0,20);
   for(const t of threads){
    const messages=await t.messages.fetch({limit:50,cache:false});
    const recent=values(messages).reverse().map(m=>m.id),state=get(id);
    // Older versions could create a text thread before discovering its parent starter was too large.
    if([C.GuildText,C.GuildAnnouncement].includes(source.type)&&!messages.has(t.id)&&!state.messages[t.id])recent.unshift(t.id);
    const tracked=Object.entries(state.messageThreads).filter(([mid,sid])=>sid===t.id&&!messages.has(mid)).map(([mid])=>mid);
    const ids=[...recent,...tracked];
    // Page reads can prove a no-op. Every edit, send, delete and held post still uses fresh individual checks.
    const unchanged=await unchangedRecentPosts(id,rev,t.id,messages);
    for(let i=0;i<ids.length;i++){
     const mid=ids[i];
     if(unchanged.has(mid)&&active(id,rev)===state)continue;
     const done=await processItem(id,rev,t.id,mid,()=>upsert(id,rev,{id:mid,channelId:t.id}));
     if(!done){await remember(id,rev,t.id,ids.slice(i+1));break;}
    }
    await processItem(id,rev,t.id,undefined,()=>metadata(id,rev,t));
   }
   await modify(id,x=>{if(x.state==='active'&&x.revision===rev){x.code='READY';x.at=Date.now();}});
  },'catchup');},
  async repair(id){const l=get(id);if(l?.state!=='paused'||(pending.get(id)??0)>0)throw new ServerNetworkError('停止後、進行中の操作が終わるまでお待ちください。');if(!l?.operation)throw new ServerNetworkError('復旧対象の処理はありません。');const {target,source}=await authority(l.owner);const pair=await inspectMirror(source,target,l.source,l.target);const op=l.operation;
   const repairCheck=async()=>{const current=get(id);if(closed||current?.state!=='paused'||current.revision!==l.revision||JSON.stringify(current.operation)!==JSON.stringify(op))throw new ServerNetworkError('復旧の対象が変わりました。');const currentPair=await authority(l.owner);if(currentPair.source.id!==source.id||currentPair.target.id!==target.id)throw new ServerNetworkError('復旧のサーバーが変わりました。');await inspectMirror(currentPair.source,currentPair.target,l.source,l.target);if(closed||get(id)?.revision!==l.revision||JSON.stringify(get(id)?.operation)!==JSON.stringify(op))throw new ServerNetworkError('復旧の対象が変わりました。');};
   await repairCheck();
   if(op.kind==='thread'){let audited=null;if(op.format==='plain'){const log=await target.fetchAuditLogs({type:AuditLogEvent.ThreadCreate,user:client.user.id,limit:100});const entries=values(log.entries).filter(e=>e.action===AuditLogEvent.ThreadCreate&&e.executorId===client.user.id&&e.reason===`astral-sync:${op.token}`);if(entries.length!==1)throw new ServerNetworkError('監査ログで作成結果を一意に確認できません。再送しません。');audited=entries[0].targetId;}const active=await pair.target.threads.fetchActive(),archived=await pair.target.threads.fetchArchived({type:'public',limit:100},false);const found=[...new Map([...values(active.threads),...values(archived.threads)].filter(t=>t.parentId===l.target&&t.ownerId===client.user.id&&(op.format==='plain'?t.id===audited:t.name.endsWith(` · ${op.source}`))).map(t=>[t.id,t])).values()];if(found.length!==1)throw new ServerNetworkError('対応するスレッドを一意に確認できません。再送せず、Discord側を確認してください。');let starter=null;if([C.GuildForum,C.GuildMedia].includes(pair.target.type)){starter=await found[0].messages.fetch({message:found[0].id,force:true,cache:false});if(starter.author.id!==client.user.id||op.format!=='plain'&&!starter.embeds?.some(e=>e.footer?.text===`astral-sync:${op.source}`))throw new ServerNetworkError('先頭投稿の対応を確認できません。');}
   await modify(id,x=>{if(JSON.stringify(x.operation)!==JSON.stringify(op))throw new ServerNetworkError('状態が変わりました。');x.threads[op.source]=found[0].id;if(starter){x.messages[op.source]=starter.id;x.messageThreads[op.source]=op.source;if(op.format==='plain'&&op.digest)(x.postHashes??={})[op.source]=op.digest;}x.operation=null;x.code='MANUAL';x.revision++;},repairCheck);
   }else if(op.kind==='message'){
    const original=await source.channels.fetch(l.source,{force:true});let match=null,sourceThreadId=null;for(const [sid,tid] of Object.entries(l.threads)){const thread=await original.guild.channels.fetch(sid,{force:true});try{await originalMessage(thread,op.source);}catch(e){if(e.code===10008||e.code===10003)continue;throw e;}const dest=await destination(l,pair.target,sid),recent=await dest.messages.fetch({limit:100,cache:false}),found=values(recent).filter(m=>m.author.id===client.user.id&&(op.format==='plain'?String(m.nonce??'')===op.source:m.embeds?.some(e=>e.footer?.text===`astral-sync:${op.source}`)));if(found.length===1){match=found[0];sourceThreadId=sid;}break;}if(!match)throw new ServerNetworkError('送信結果を一意に確認できません。再送せず、Discord側を確認してください。');await modify(id,x=>{if(JSON.stringify(x.operation)!==JSON.stringify(op))throw new ServerNetworkError('状態が変わりました。');x.messages[op.source]=match.id;x.messageThreads[op.source]=sourceThreadId;if(op.format==='plain'&&op.digest)(x.postHashes??={})[op.source]=op.digest;x.operation=null;x.code='MANUAL';x.revision++;},repairCheck);
   }else if(op.kind==='edit'){
    const sid=l.messageThreads[op.source];if(!sid||!l.messages[op.source])throw new ServerNetworkError('投稿の対応表を確認できません。');const original=await source.channels.fetch(sid,{force:true}),fresh=await originalMessage(original,op.source),dest=await destination(l,pair.target,sid),actual=await ownMessage(dest,l.messages[op.source]);
    await readable(original,l.owner);if(op.format==='plain'){if(op.digest&&op.digest!==mirrorPostHash(fresh)||!await mirrorPostMatches(actual,op.fileDigest?mirrorPost(fresh):await prepare(fresh),{read:readAttachment,fileDigest:op.fileDigest,signal:shutdown.signal}))throw new ServerNetworkError('編集内容の一致を確認できません。再送せず停止します。');}else{const wanted=legacyMirrorPost(fresh),a=actual.embeds?.[0],w=wanted.embeds[0];if(actual.content!==(wanted.content??'')||a?.description!==w.description||a?.author?.name!==w.author.name||a?.footer?.text!==w.footer.text||JSON.stringify((a?.fields??[]).map(f=>({name:f.name,value:f.value})))!==JSON.stringify(w.fields??[]))throw new ServerNetworkError('編集内容の一致を確認できません。再送せず停止します。');}
    await modify(id,x=>{if(JSON.stringify(x.operation)!==JSON.stringify(op))throw new ServerNetworkError('状態が変わりました。');if(op.format==='plain')(x.postHashes??={})[op.source]=mirrorPostHash(fresh);x.operation=null;x.code='MANUAL';x.revision++;},repairCheck);
   }else if(op.kind==='delete'){
    const isThread=!!l.threads[op.source],sid=isThread?op.source:l.messageThreads[op.source],destId=isThread?l.threads[op.source]:l.messages[op.source];if(!sid||!destId)throw new ServerNetworkError('削除の対応表を確認できません。');let absent=false;
    try{if(isThread)await target.channels.fetch(destId,{force:true});else{const dest=await destination(l,pair.target,sid);await ownMessage(dest,destId);}}catch(e){if(e.code===10003||!isThread&&e.code===10008)absent=true;else throw e;}
    if(!absent)throw new ServerNetworkError('同期先が残っています。自動で削除し直しません。');await modify(id,x=>{if(JSON.stringify(x.operation)!==JSON.stringify(op))throw new ServerNetworkError('状態が変わりました。');if(isThread){delete x.threads[op.source];if(x.tagOrders)delete x.tagOrders[op.source];for(const [mid,tid]of Object.entries(x.messageThreads))if(tid===sid){delete x.messages[mid];delete x.messageThreads[mid];if(x.postHashes)delete x.postHashes[mid];}}else{delete x.messages[op.source];delete x.messageThreads[op.source];if(x.postHashes)delete x.postHashes[op.source];}x.operation=null;x.code='MANUAL';x.revision++;},repairCheck);
   }else if(op.kind==='tags'){
    if(op.format!=='plain'||!validMirrorTagIntent(op))throw new ServerNetworkError('タグの確認記録を確認してください。');const dest=await destination(l,pair.target,op.source);if(!sameMirrorTags(dest.appliedTags??[],op.tags))throw new ServerNetworkError('タグの反映を確認できません。自動で付け直しません。');await modify(id,x=>{if(JSON.stringify(x.operation)!==JSON.stringify(op))throw new ServerNetworkError('状態が変わりました。');if(op.tags.length===op.tagOrder.length)(x.tagOrders??={})[op.source]=[...op.tagOrder];x.operation=null;x.code='MANUAL';x.revision++;},repairCheck);
   }else if(op.kind==='metadata'){
    const original=await source.channels.fetch(op.source,{force:true}),dest=await destination(l,pair.target,op.source),tags=(original.appliedTags??[]).map(t=>l.tags[t]).sort();if(dest.name!==(op.format==='plain'?mirrorThreadName(original):legacyThreadName(original))||dest.archived!==original.archived||dest.locked!==original.locked||dest.rateLimitPerUser!==original.rateLimitPerUser||dest.autoArchiveDuration!==original.autoArchiveDuration||JSON.stringify([...(dest.appliedTags??[])].sort())!==JSON.stringify(tags))throw new ServerNetworkError('スレッド設定の一致を確認できません。再送せず停止します。');await modify(id,x=>{if(JSON.stringify(x.operation)!==JSON.stringify(op))throw new ServerNetworkError('状態が変わりました。');x.operation=null;x.code='MANUAL';x.revision++;},repairCheck);
   }else throw new ServerNetworkError('結果を確認できません。自動再実行はしません。');
  },
 };
}
