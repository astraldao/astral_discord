import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Collection,ChannelType as C} from 'discord.js';
import {createThreadMirror} from '../src/thread-mirror.js';
import {MIRROR_UPLOAD_LIMIT} from '../src/thread-mirror-post.js';
import {validateNetwork,ServerNetworkError,ServerNetworkStore} from '../src/server-network-store.js';
import {G,A,T,M,R,mirrorFixture,sourceMessage,sourceThread,map} from './helpers/server-network-fixture.js';

const dest=(f,id=T)=>f.b.g.channels.cache.get(f.link().threads[id]);
const contents=thread=>[...thread.messages.cache.values()].map(m=>m.content);
const nextId=(id,n=1)=>String(BigInt(id)+BigInt(n));
const large='あ'.repeat(2001);
const tooBig={id:R,name:'private.pdf',size:MIRROR_UPLOAD_LIMIT+1,url:'PRIVATE_SIGNED_URL'};
const emptyHistory=()=>Promise.resolve({threads:new Collection()});

test('resuming a v7.5.4 LIMIT keeps existing mappings and continues other threads in that same catchup',async()=>{
 const f=await mirrorFixture(),mirror=createThreadMirror(f);
 await mirror.thread(f.thread);
 const original=f.link().threads[T],bad=sourceThread(f.a.g,nextId(T),A),first=sourceMessage(bad,bad.id,large);
 const waiting=sourceMessage(bad,nextId(M),'waiting');
 await f.store.update(d=>{Object.assign(d.links[0],{state:'paused',code:'LIMIT'});});
 await f.store.recover();
 assert.equal(f.link().state,'paused');
 await mirror.resume(f.id);
 assert.equal(f.link().state,'active');
 assert.equal(f.link().threads[T],original);
 assert.deepEqual(contents(dest(f)),['先頭','hello']);
 assert.equal(dest(f,bad.id),undefined);
 assert.deepEqual(f.link().held[bad.id],{post:first.id,channel:bad.id,kind:'body',amount:2001,waiting:[first.id,waiting.id]});
 assert.doesNotThrow(()=>validateNetwork(JSON.parse(JSON.stringify(f.store.get()))));
});

test('a corrected blocker replays distinct queued replies in source order and keeps their latest text and exact file bytes',async()=>{
 const f=await mirrorFixture(),bytes=Buffer.from('image');
 const mirror=createThreadMirror({...f,readAttachment:async()=>Buffer.from(bytes)});
 f.message.attachments=map([tooBig]);
 await mirror.message(f.message);
 assert.deepEqual(contents(dest(f)),['先頭']);
 const older=sourceMessage(f.thread,nextId(M),'before edit'),later=sourceMessage(f.thread,nextId(M,2),'last');
 await mirror.message(later);await mirror.message(older);older.content='after edit';await mirror.message(older);
 const dropped=sourceMessage(f.thread,nextId(M,3),'gone');await mirror.message(dropped);
 f.thread.messages.cache.delete(dropped.id);await mirror.remove(dropped);
 assert.deepEqual(contents(dest(f)),['先頭']);
 assert.doesNotMatch(JSON.stringify(f.link().held),/private|PRIVATE|after edit|last|image/);
 f.message.attachments=map([{...tooBig,size:bytes.length}]);
 await mirror.message(f.message);await mirror.message(f.message);await mirror.catchup(f.id);
 assert.equal(f.link().held,undefined);
 assert.deepEqual(contents(dest(f)),['先頭','hello','after edit','last']);
 const files=dest(f).messages.cache.get(f.link().messages[M]).files;
 assert.deepEqual(files.map(file=>[file.name,file.attachment]),[['private.pdf',bytes]]);
});

test('held IDs replay after restart even outside the latest 20 threads / 50 messages',async t=>{
 const f=await mirrorFixture(),seed=f.store.get(),dir=await mkdtemp(join(tmpdir(),'astral-held-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const path=join(dir,'network.json');
 f.store=new ServerNetworkStore(path,G);await f.store.update(d=>Object.assign(d,seed));f.link=()=>f.store.get().links[0];
 let mirror=createThreadMirror(f);
 f.message.content=large;await mirror.message(f.message);
 const waiting=sourceMessage(f.thread,nextId(M),'newer');await mirror.message(waiting);
 await mirror.close();f.store=await new ServerNetworkStore(path,G).load();await f.store.recover();mirror=createThreadMirror(f);
 f.source.threads.fetchActive=emptyHistory;f.source.threads.fetchArchived=emptyHistory;
 f.message.content='fixed';await mirror.catchup(f.id);
 assert.equal(f.link().held,undefined);
 assert.deepEqual(contents(dest(f)),['先頭','fixed','newer']);
});

test('a second blocked reply stays held after the first is fixed, and a deleted blocker releases subsequent IDs',async()=>{
 const f=await mirrorFixture(),mirror=createThreadMirror(f);
 f.message.content=large;await mirror.message(f.message);
 const second=sourceMessage(f.thread,nextId(M),large),last=sourceMessage(f.thread,nextId(M,2),'last');
 await mirror.message(second);await mirror.message(last);
 f.message.content='fixed';await mirror.message(f.message);
 assert.deepEqual(f.link().held[T].waiting,[second.id,last.id]);assert.equal(f.link().held[T].post,second.id);
 f.thread.messages.cache.delete(second.id);await mirror.remove(second);
 assert.equal(f.link().held,undefined);assert.deepEqual(contents(dest(f)),['先頭','fixed','last']);
});

test('a parent starter is checked before creating a text thread and a parent edit releases queued replies',async()=>{
 const f=await mirrorFixture(C.GuildText),mirror=createThreadMirror(f);
 const parent={...f.first,channel:f.source,channelId:A,content:large};f.thread.fetchStarterMessage=async()=>parent;
 f.thread.messages.cache.delete(T);
 await mirror.message(f.message);
 assert.equal(f.link().held[T].channel,A);assert.equal(dest(f),undefined);
 assert.equal(f.b.g.auditEntries.size,0);
 parent.content='fixed parent';await mirror.message(parent);
 assert.equal(f.link().held,undefined);assert.deepEqual(contents(dest(f)),['fixed parent','hello']);
});

test('catchup repairs a mapped text thread with a missing parent-starter mapping left by an older version',async()=>{
 const f=await mirrorFixture(C.GuildText),mirror=createThreadMirror(f);
 f.thread.messages.cache.delete(T);await mirror.thread(f.thread);
 const tid=f.link().threads[T],parent={...f.first,channel:f.source,channelId:A,content:'parent'};
 f.thread.fetchStarterMessage=async()=>parent;
 await mirror.catchup(f.id);await mirror.catchup(f.id);
 assert.equal(f.link().threads[T],tid);assert.deepEqual(contents(dest(f)),['parent','hello']);
});

test('holding an archived reply does not unlock or unarchive the destination, and unchanged catchup does not patch it',async()=>{
 const f=await mirrorFixture(),mirror=createThreadMirror(f);f.thread.archived=true;f.thread.locked=true;
 await mirror.thread(f.thread);const edits=[];dest(f).onEdit=data=>edits.push(data);
 f.message.content=large;await mirror.message(f.message);assert.deepEqual(edits,[]);
 assert.equal(dest(f).archived,true);assert.equal(dest(f).locked,true);
 f.message.content='fixed';await mirror.message(f.message);
 assert.deepEqual(edits.map(data=>data.archived),[false,true]);
 edits.length=0;await mirror.catchup(f.id);assert.deepEqual(edits,[]);
});

test('a failed held-thread lookup preserves its copy; a confirmed gateway deletion removes it',async()=>{
 for(const missing of [true,false]){
  const f=await mirrorFixture(),mirror=createThreadMirror(f);
  f.message.content=large;await mirror.message(f.message);const tid=f.link().threads[T];
  if(missing){f.a.g.channels.cache.delete(T);}else{f.allow(false);}
  await mirror.catchup(f.id);
  assert.ok(f.b.g.channels.cache.has(tid));assert.ok(f.link().held[T]);
  assert.equal(f.link().state,missing?'active':'paused');
  if(missing){
   assert.equal(f.link().held[T].unavailable,true);await mirror.thread(f.thread,true);
   assert.equal(f.b.g.channels.cache.has(tid),false);assert.equal(f.link().held,undefined);
  }
 }
});

test('uncertain sends during recovery still require manual proof before replaying pending messages',async()=>{
 const f=await mirrorFixture(),mirror=createThreadMirror(f);f.message.content=large;await mirror.message(f.message);
 const after=sourceMessage(f.thread,nextId(M),'last');await mirror.message(after);
 f.message.content='fixed';dest(f).onSend=()=>{throw new Error('lost acknowledgement');};
 await mirror.message(f.message);
 assert.equal(f.link().code,'API_UNKNOWN');assert.equal(f.link().operation.kind,'message');
 assert.ok(f.link().held[T]);assert.deepEqual(contents(dest(f)),['先頭','fixed']);
 await assert.rejects(mirror.resume(f.id));await mirror.repair(f.id);dest(f).onSend=null;
 await mirror.resume(f.id);assert.deepEqual(contents(dest(f)),['先頭','fixed','last']);
 assert.equal(f.link().held,undefined);
});

test('size, count and embed limits have distinct bounded reason codes; foreign and unexpected data are rejected',async()=>{
 const f=await mirrorFixture(),mirror=createThreadMirror(f);
 f.first.attachments=map([tooBig]);await mirror.thread(f.thread);
 const baseline=f.store.get();
 for(const mutate of [h=>{h.channel=M;},h=>{h.waiting=[M];},h=>{h.waiting=[T,T];},h=>{h.kind='confidential';},h=>{h.amount=-1;},h=>{h.body='private';},h=>{h.waiting=Array.from({length:2001},(_,i)=>nextId(T,i));}]){
  const data=structuredClone(baseline);mutate(data.links[0].held[T]);assert.throws(()=>validateNetwork(data),ServerNetworkError);
 }
 f.first.attachments=map(Array.from({length:11},(_,i)=>({...tooBig,id:nextId(M,i),size:1})));
 await mirror.message(f.first);assert.equal(f.link().held[T].kind,'files');
 f.first.attachments.clear();f.first.embeds=Array.from({length:11},()=>({type:'rich',title:'a'}));
 await mirror.message(f.first);assert.equal(f.link().held[T].kind,'embeds');
});

test('a Discord bulk delete consumes a single queue slot and still removes the mapped messages',async()=>{
 const f=await mirrorFixture(),mirror=createThreadMirror(f);await mirror.message(f.message);
 const messages=Array.from({length:99},(_,i)=>({...f.message,id:nextId(M,i)}));
 const work=mirror.thread(f.thread);
 await Promise.all([work,mirror.removeBulk(map([...messages,{...f.first}]))]);
 assert.equal(f.link().state,'active');assert.deepEqual(f.link().messages,{});
});

test('bursts beyond the inbound queue limit record one distinct recoverable stop',async()=>{
 const f=await mirrorFixture(),mirror=createThreadMirror(f);
 await Promise.all(Array.from({length:110},(_,i)=>mirror.message({...f.message,id:nextId(M,i)})));
 assert.equal(f.link().state,'paused');assert.equal(f.link().limit,'queue');assert.equal(f.link().revision,1);
 await mirror.resume(f.id);assert.equal(f.link().state,'active');assert.equal(f.link().limit,undefined);
});

test('a stale or disabled resume preserves the old paused link',async()=>{
 const f=await mirrorFixture();let enabled=false;const mirror=createThreadMirror({...f,enabled:()=>enabled});
 await mirror.pause(f.id);
 await assert.rejects(mirror.resume(f.id),/Intent/);
 enabled=true;let checks=0;
 await assert.rejects(mirror.resume(f.id,{check:()=>{if(++checks===2)throw new ServerNetworkError('expired');}}),/expired/);
 assert.equal(f.link().state,'paused');assert.equal(dest(f),undefined);
});

test('repeated refreshes share a pending queue slot, including an edit arriving during the first send',async()=>{
 const f=await mirrorFixture(),mirror=createThreadMirror(f);await mirror.thread(f.thread);
 const entered=Promise.withResolvers(),release=Promise.withResolvers();
 dest(f).onSend=()=>{entered.resolve();return release.promise;};
 const first=mirror.message(f.message);await entered.promise;
 f.message.content='edited during send';
 const repeated=Array.from({length:150},()=>mirror.message(f.message));
 release.resolve();await Promise.all([first,...repeated]);
 assert.equal(f.link().state,'active');assert.deepEqual(contents(dest(f)),['先頭','edited during send']);
});

test('unrelated gateway events skip synchronization records and Discord lookups',async t=>{
 const f=await mirrorFixture(),authority=t.mock.fn(f.authority),mirror=createThreadMirror({...f,authority});
 const clone=t.mock.method(globalThis,'structuredClone'),m={id:M,guildId:G,channelId:R};
 await mirror.message(m);await mirror.remove(m);await mirror.removeBulk(map([m]));
 await mirror.thread({id:M,guildId:G,parentId:R});await mirror.channelDelete({id:R});
 assert.equal(clone.mock.callCount(),0);assert.equal(authority.mock.callCount(),0);
 await mirror.close();
});

test('mirror reads follow committed record identities across failed writes, saves and reloads',async t=>{
 const f=await mirrorFixture(),dir=await mkdtemp(join(tmpdir(),'mirror-reads-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const store=new ServerNetworkStore(join(dir,'network.json'),G),read=store.mirrorLinkReader(),otherRead=store.mirrorLinkReader();
 await store.update(d=>Object.assign(d,f.store.get()));
 const before=read(f.id);assert.equal(read(f.id),before);
 otherRead(f.id).threads[T]=M;assert.equal(before.threads[T],undefined);
 const [route]=store.mirrorRoutes();assert.equal(route.tracksThread(T),false);
 let checks=0;
 await assert.rejects(store.update(d=>{d.links[0].threads[T]=M;},()=>{if(++checks===2)throw new ServerNetworkError('取消');}),/取消/);
 assert.equal(read(f.id),before);assert.equal(store.mirrorRoutes()[0].tracksThread(T),false);
 const saved=await store.update(d=>{d.links[0].threads[T]=M;});
 saved.links[0].threads[T]=R;
 assert.equal(read(f.id).threads[T],M);assert.equal(store.mirrorRoutes()[0].tracksThread(T),true);
 const second=read(f.id);await store.load();assert.notEqual(read(f.id),second);assert.equal(read(f.id).threads[T],M);
 await store.update(d=>{d.links=[];});assert.equal(read(f.id),undefined);
});

test('a mirrored reply only clones the full network for its two durable writes',async t=>{
 const f=await mirrorFixture(),mirror=createThreadMirror(f);await mirror.thread(f.thread);
 const writes=t.mock.method(f.store,'update'),clone=t.mock.method(globalThis,'structuredClone');await mirror.message(f.message);
 const full=clone.mock.calls.filter(c=>Array.isArray(c.arguments[0]?.links));
 assert.equal(writes.mock.callCount(),2);assert.ok(full.length<=2);assert.ok(dest(f).messages.cache.has(f.link().messages[M]));
 assert.equal(f.link().operation,null);await mirror.close();
});

test('catchup verifies 50 unchanged copies in two fresh message pages',async t=>{
 const f=await mirrorFixture(),mirror=createThreadMirror(f);
 for(let i=0;i<48;i++)sourceMessage(f.thread,nextId(M,i+1),'返信'+i);
 await mirror.catchup(f.id);
 const target=dest(f),readSource=t.mock.method(f.thread.messages,'fetch'),readTarget=t.mock.method(target.messages,'fetch'),send=t.mock.method(target,'send'),edit=t.mock.method(target.messages,'edit');
 await mirror.catchup(f.id);
 for(const read of [readSource,readTarget])assert.deepEqual(read.mock.calls.map(c=>c.arguments[0]),[{limit:50,cache:false}]);
 assert.equal(send.mock.callCount(),0);assert.equal(edit.mock.callCount(),0);
 assert.equal(f.link().state,'active');assert.equal(target.messages.cache.size,50);await mirror.close();
});

test('a write invalidates the page proof and later replies are read again in source order',async()=>{
 const f=await mirrorFixture(),mirror=createThreadMirror(f),later=sourceMessage(f.thread,nextId(M),'前の内容');
 await mirror.catchup(f.id);
 const target=dest(f),link=f.link(),edits=[];
 target.onMessageEdit=m=>{edits.push(m.content);if(m.id===link.messages[M])later.content='反映中の編集';};
 f.message.content='最初に反映';await mirror.catchup(f.id);
 assert.deepEqual(edits,['最初に反映','反映中の編集']);
 assert.equal(target.messages.cache.get(link.messages[later.id]).content,later.content);await mirror.close();
});

test('a failed destination page or a missing entry falls back to checking individual copies',async t=>{
 const f=await mirrorFixture(),mirror=createThreadMirror(f);await mirror.catchup(f.id);
 const target=dest(f),copyId=f.link().messages[M],fetch=target.messages.fetch.bind(target.messages);
 let failure=true,omit=true;const individual=[];
 t.mock.method(target.messages,'fetch',async options=>{
  if(options.message){individual.push(options.message);return fetch(options);}
  if(failure)throw new Error('page unavailable');
  const page=await fetch(options);if(omit)page.delete(copyId);return page;
 });
 await mirror.catchup(f.id);assert.ok(individual.includes(copyId));assert.equal(f.link().state,'active');
 failure=false;individual.length=0;await mirror.catchup(f.id);
 assert.deepEqual(individual,[copyId]);assert.equal(f.link().state,'active');
 omit=false;target.messages.cache.get(copyId).author={id:R};await mirror.catchup(f.id);
 assert.equal(f.link().state,'paused');assert.equal(target.messages.cache.size,2);await mirror.close();
});

test('batched confirmation requires current source visibility and stops before reading the destination if revoked',async t=>{
 const f=await mirrorFixture(),mirror=createThreadMirror(f);await mirror.catchup(f.id);
 const target=dest(f),page=t.mock.method(target.messages,'fetch'),post=t.mock.method(target,'send');
 f.thread.permissionsFor=()=>({has:()=>false});
 await mirror.catchup(f.id);
 assert.equal(f.link().state,'paused');assert.equal(page.mock.callCount(),0);assert.equal(post.mock.callCount(),0);await mirror.close();
});

test('posts outside the recent page still get checked for deletions after a batched comparison',async()=>{
 const f=await mirrorFixture(),mirror=createThreadMirror(f),older=sourceMessage(f.thread,nextId(M,1),'過去の投稿');
 await mirror.catchup(f.id);const target=dest(f),oldCopy=f.link().messages[older.id];
 f.thread.messages.cache.delete(older.id);
 await mirror.catchup(f.id);
 assert.equal(f.link().messages[older.id],undefined);assert.ok(!target.messages.cache.has(oldCopy));
 assert.equal(target.messages.cache.size,2);assert.equal(f.link().state,'active');await mirror.close();
});
