import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import {crc32} from 'node:zlib';
import {fitMirrorImage} from '../src/thread-mirror-image.js';
import {fitMirrorPreview} from '../src/thread-mirror-preview.js';
import {MIRROR_UPLOAD_LIMIT,MirrorMediaLimitError,prepareMirrorPost,readMirrorAttachment} from '../src/thread-mirror-post.js';
import {createThreadMirror} from '../src/thread-mirror.js';
import {validateNetwork} from '../src/server-network-store.js';
import {describePostLimit} from '../src/thread-mirror-limits.js';
import {scanFixture} from './helpers/thread-mirror-scan.js';
import {mirrorFixture,map,T,M} from './helpers/server-network-fixture.js';

function attachment(name,size,width,height){
 return {name,size,width,height,id:M,description:'元の説明',
  url:`https://cdn.discordapp.com/attachments/${T}/${M}/${name}?ex=123&is=456&hm=example`};
}
const source=file=>({id:T,channelId:T,content:'元の本文',embeds:[],attachments:map([file])});

test('the exact A4 600 dpi case clears a v7.6.0 imageFit hold and copies its reply once',async()=>{
 const f=await mirrorFixture(),input=await scanFixture(600),file=attachment('SPOILER_A4.png',input.length,4961,7016);
 assert.equal(file.size,13211697);f.first.attachments=map([file]);
 await f.store.update(d=>{const l=d.links[0];l.held={[T]:{kind:'bytes',channel:T,post:T,waiting:[T,M],amount:file.size}};l.imageIssues={[T]:'imageFit'};});
 await f.store.recover();let reads=0;
 const mirror=createThreadMirror({...f,readAttachment:async url=>{assert.equal(url,file.url);reads++;return input;}});
 await mirror.catchup(f.id);await mirror.catchup(f.id);
 const l=f.link(),messages=f.b.g.channels.cache.get(l.threads[T]).messages.cache;
 assert.equal(l.held,undefined);assert.equal(l.imageIssues,undefined);assert.equal(l.imageDiagnostics,undefined);
 assert.equal(l.state,'active');assert.equal(reads,1);assert.equal(messages.size,2);assert.equal(messages.get(l.messages[M]).content,'hello');
 const [sent]=messages.get(l.messages[T]).files,meta=await sharp(sent.attachment).metadata();
 assert.equal(sent.name,file.name);assert.equal(sent.description,file.description);assert.equal(meta.format,'png');
 assert.ok(sent.attachment.length<=MIRROR_UPLOAD_LIMIT&&sent.attachment.length>MIRROR_UPLOAD_LIMIT*.97);
 assert.ok(meta.width*meta.height<=16*1024*1024&&Math.abs(meta.width*7016-meta.height*4961)<=7016);
});

test('oversized A4 JPEG respects display orientation and the working pixel cap',async()=>{
 const original=await sharp({create:{width:4961,height:7016,channels:3,background:'#eceaf4'}})
  .jpeg().withMetadata({orientation:6}).toBuffer();
 const budget=Math.floor(original.length*.74),output=await fitMirrorImage(original,'jpeg',budget);
 assert.ok(output&&output.length<=budget);
 const meta=await sharp(output).metadata();assert.equal(meta.format,'jpeg');assert.ok(meta.width>meta.height);
 assert.ok(meta.width*meta.height<=16*1024*1024);assert.ok(Math.abs(meta.width*4961-meta.height*7016)<=7016);
});

test('when the local engine cannot run, only fitting previews of the same signed attachment are sent',async()=>{
 const w=200,h=280,raw=Buffer.alloc(w*h*3);let state=19371;
 for(let i=0;i<raw.length;i++){state^=state<<13;state^=state>>>17;state^=state<<5;raw[i]=state&255;}
 const input=await sharp(raw,{raw:{width:w,height:h,channels:3}}).png().toBuffer(),file=attachment('paper.png',input.length,w,h);
 file.url+='&format=webp&unrelated=omit';file.proxyURL='https://example.org/foreign';const widths=[];
 const max=Math.floor(input.length*.65),post=await prepareMirrorPost(source(file),{max,
  fitImage:async(_input,_format,_budget,_signal,reason)=>{reason('engine');return null;},
  read:async(url,{max:cap,signal})=>{
   if(url===file.url)return input;
   const u=new URL(url);assert.equal(u.origin,'https://media.discordapp.net');assert.equal(u.pathname,new URL(file.url).pathname);
   assert.deepEqual([...u.searchParams.keys()].sort(),['ex','format','height','hm','is','width']);assert.equal(u.searchParams.get('hm'),'example');
   assert.equal(u.searchParams.get('format'),'png');assert.equal(cap,max);assert.ok(signal instanceof AbortSignal);
   const width=Number(u.searchParams.get('width')),height=Number(u.searchParams.get('height'));widths.push(width);
   if(width>150)throw new MirrorMediaLimitError('fileSize');
   return sharp(input).resize(width,height,{fit:'fill'}).png().toBuffer();
  },
 });
 const [sent]=post.files,m=await sharp(sent.attachment).metadata();
 assert.equal(post.content,'元の本文');assert.equal(sent.name,file.name);assert.equal(sent.description,file.description);
 assert.ok(sent.attachment.length<=max&&widths.length<=5);assert.ok(widths.some(n=>n>150));
 assert.equal(m.width,Math.max(...widths.filter(n=>n<=150)));assert.equal(m.format,'png');
});

test('preview rejects foreign paths, animation, different aspect, lost transparency, and wrong or incomplete bytes',async()=>{
 const input=await sharp({create:{width:120,height:160,channels:4,background:{r:30,g:80,b:200,alpha:.5}}}).png().toBuffer();
 const file=attachment('paper.png',input.length,120,160);
 const options={file,format:'png',original:input,budget:input.length,read:()=>assert.fail('foreign or animated preview request')};
 for(const url of [file.url.replace('cdn.discordapp.com','example.org'),file.url.replace('/'+M+'/','/'+T+'/'),file.url.replace('https://','http://')])
  assert.equal(await fitMirrorPreview({...options,file:{...file,url}}),null);
 const chunk=Buffer.alloc(20);chunk.writeUInt32BE(8);chunk.write('acTL',4);chunk.writeUInt32BE(2,8);chunk.writeUInt32BE(crc32(chunk.subarray(4,-4)),16);
 const animated=Buffer.concat([input.subarray(0,33),chunk,input.subarray(33)]);assert.equal(await fitMirrorPreview({...options,original:animated}),null);
 for(const bad of [Buffer.from('<html>'),input.subarray(0,-12),await sharp(input).resize(1,1).png().toBuffer(),await sharp(input).resize(12,12).png().toBuffer(),
  await sharp(input).resize(12,16).removeAlpha().png().toBuffer(),await sharp(input).resize(12,16).jpeg().toBuffer()]){
  assert.equal(await fitMirrorPreview({...options,read:async()=>bad}),null);
 }
});

test('parent shutdown cancels a fallback read without sending a partial post',async()=>{
 const bytes=await sharp({create:{width:64,height:48,channels:3,background:'#85909b'}}).png().toBuffer(),file=attachment('paper.png',bytes.length,64,48);
 const controller=new AbortController(),started=Promise.withResolvers();
 const work=prepareMirrorPost(source(file),{max:bytes.length-1,signal:controller.signal,
  fitImage:async(_input,_format,_budget,_signal,fail)=>{fail('timeout');return null;},
  read:async(url,{signal})=>{
   if(url===file.url)return bytes;
   started.resolve();return new Promise((_resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));
  },
 });
 await started.promise;controller.abort();await assert.rejects(work,e=>e.name==='AbortError');
});

test('failure records give safe per-file dimensions and cause, survive restart, and clear on recovery',async()=>{
 const f=await mirrorFixture(),file=attachment('private-scenario.jpg',MIRROR_UPLOAD_LIMIT+1,4961,7016);
 f.first.attachments=map([file]);
 const mirror=createThreadMirror({...f,readAttachment:async()=>Buffer.alloc(file.size)});
 await mirror.thread(f.thread);await f.store.recover();
 const l=f.link(),detail=l.imageDiagnostics[T],line=describePostLimit(l.held[T],l.imageIssues[T],detail);
 assert.deepEqual(detail,{reason:'format',format:'jpeg',index:1,width:4961,height:7016});
 assert.match(line,/添付1.*JPEG.*4,961×7,016.*形式/);assert.doesNotMatch(line,/private-scenario|https/);
 for(const change of [d=>{d.url=file.url;},d=>{d.reason='private';},d=>{d.height=0;},d=>{d.index=11;}]){
  const data=f.store.get();change(data.links[0].imageDiagnostics[T]);assert.throws(()=>validateNetwork(data));
 }
 f.first.attachments.clear();await mirror.catchup(f.id);
 assert.equal(f.link().held,undefined);assert.equal(f.link().imageDiagnostics,undefined);
});

test('native dimension limits and decoder errors are retained as distinct fixed reasons',async()=>{
 const img=await sharp({create:{width:12,height:8,channels:3,background:'white'}}).png().toBuffer();
 const oversized=Buffer.from(img);oversized.writeUInt32BE(15000,16);oversized.writeUInt32BE(15000,20);oversized.writeUInt32BE(crc32(oversized.subarray(12,29)),29);
 let reason;const capture=r=>{reason=r;};assert.equal(await fitMirrorImage(oversized,'png',1000,undefined,capture),null);assert.equal(reason,'geometry');
 const broken=img.subarray(0,42);assert.equal(await fitMirrorImage(broken,'png',1000,undefined,capture),null);assert.equal(reason,'format');
 const bad=Buffer.from(img);const pos=bad.indexOf('IDAT');bad[pos+4]=0;
 assert.equal(await fitMirrorImage(bad,'png',1000,undefined,capture),null);assert.equal(reason,'decode');
});

test('repeated catchup controls share an active image recovery until it completes',async()=>{
 const f=await mirrorFixture(),entered=Promise.withResolvers(),release=Promise.withResolvers();
 const file=attachment('under.png',20,10,10);f.first.attachments=map([file]);let reads=0,scans=0;
 const fetch=f.source.threads.fetchActive.bind(f.source.threads);
 f.source.threads.fetchActive=async(...args)=>{scans++;return fetch(...args);};
 const read=f.store.mirrorLinkReader();let snapshots=0;
 f.store.mirrorLinkReader=()=>id=>{snapshots++;return read(id);};
 const mirror=createThreadMirror({...f,readAttachment:async()=>{reads++;entered.resolve();await release.promise;return Buffer.alloc(20);}});
 const first=mirror.catchup(f.id);await entered.promise;
 const before=snapshots;assert.equal(mirror.checking(f.id),true);assert.equal(snapshots,before);
 const second=mirror.catchup(f.id);release.resolve();await Promise.all([first,second]);
 const after=snapshots;assert.equal(mirror.checking(f.id),false);assert.equal(snapshots,after);assert.equal(reads,1);assert.equal(scans,1);
});

test('an unavailable Discord preview releases its response and stops further probes',async()=>{
 const original=await sharp({create:{width:128,height:160,channels:3,background:'#faf0df'}}).png().toBuffer();
 const file=attachment('paper.png',original.length,128,160);let requests=0,cancelled=0;
 const read=(url,options)=>readMirrorAttachment(url,{...options,fetcher:async()=>{
  requests++;return new Response(new ReadableStream({cancel(){cancelled++;}}),{status:403});
 }});
 assert.equal(await fitMirrorPreview({file,format:'png',original,budget:original.length-1,read}),null);
 assert.equal(requests,1);assert.equal(cancelled,1);
});
