import test from 'node:test';
import assert from 'node:assert/strict';
import {crc32} from 'node:zlib';
import sharp from 'sharp';
import {withImageWorker,imageWorkerBusy} from '../src/image-worker-process.js';
import {fitMirrorImage,matchesMirrorImage,mirrorImageFormat,mirrorImageInputLimit} from '../src/thread-mirror-image.js';
import {mirrorPostMatches,prepareMirrorPost,MIRROR_UPLOAD_LIMIT} from '../src/thread-mirror-post.js';
import {createThreadMirror} from '../src/thread-mirror.js';
import {mirrorFixture,map,M,T,G,R} from './helpers/server-network-fixture.js';

function noise(width,height,channels=3){
 const bytes=Buffer.allocUnsafe(width*height*channels);let state=48653;
 for(let i=0;i<bytes.length;i++){state^=state<<13;state^=state>>>17;state^=state<<5;bytes[i]=state&255;}
 return bytes;
}
const pixels=(w,h)=>sharp(noise(w,h),{raw:{width:w,height:h,channels:3}});
function padPng(png,size){
 const chunk=Buffer.alloc(size-png.length,32);
 chunk.writeUInt32BE(chunk.length-12);chunk.write('tEXt',4);chunk.write('Note\0',8);
 chunk.writeUInt32BE(crc32(chunk.subarray(4,-4)),chunk.length-4);
 return Buffer.concat([png.subarray(0,-12),chunk,png.subarray(-12)]);
}
const file=(name,size,id=M)=>({name,id,size,url:`https://cdn.discordapp.com/attachments/${T}/${id}/${name}`,description:'元画像の説明'});
const message=(...attachments)=>({id:T,channelId:T,guildId:G,content:'本文',embeds:[],attachments:map(attachments)});

test('the reported 13,211,697-byte case recovers a persisted v7.5.5 hold with one fitted image and the waiting reply',async()=>{
 const f=await mirrorFixture(),width=2080,height=2110,reported=13211697;
 const original=padPng(await pixels(width,height).png().toBuffer(),reported);
 const attachment=file('SPOILER_シナリオ.png',original.length);f.first.attachments=map([attachment]);f.first.embeds=[{type:'rich',image:{url:attachment.url}}];
 await f.store.update(d=>{d.links[0].held={[T]:{kind:'bytes',channel:T,post:T,amount:reported,waiting:[T,M]}};});
 await f.store.recover();let reads=0;
 const mirror=createThreadMirror({...f,readAttachment:async(_url,{max})=>{assert.equal(max,reported);reads++;return original;}});
 await mirror.catchup(f.id);await mirror.catchup(f.id);
 const l=f.link();assert.equal(l.held,undefined);assert.equal(l.state,'active');assert.equal(reads,1);
 const target=f.b.g.channels.cache.get(l.threads[T]);assert.equal(target.messages.cache.size,2);
 const starter=target.messages.cache.get(l.messages[T]),out=starter.files[0],meta=await sharp(out.attachment).metadata();
 assert.equal(out.name,attachment.name);assert.equal(out.description,attachment.description);assert.equal(meta.format,'png');
 assert.equal(starter.embeds[0].image.url,'attachment://'+attachment.name);assert.equal(target.messages.cache.get(l.messages[M]).content,'hello');
 assert.ok(out.attachment.length<=MIRROR_UPLOAD_LIMIT);assert.ok(out.attachment.length>MIRROR_UPLOAD_LIMIT*0.97);
 assert.deepEqual([meta.width,meta.height],[width,height]);
});

test('under the aggregate limit and exactly at it every original byte is kept',async()=>{
 const data=Buffer.from('original'),p=message(file('SPOILER_x.gif',data.length),file('notes.pdf',data.length,R));
 for(const max of [data.length*2,data.length*2+1]){
  const result=await prepareMirrorPost(p,{max,read:async()=>data,fitImage:()=>assert.fail('unnecessary conversion')});
  assert.deepEqual(result.files.map(f=>f.attachment),[data,data]);assert.equal(result.files[0].name,'SPOILER_x.gif');
 }
});

test('mixed attachments reserve document bytes, retain small originals, donate spare budget and keep order',async()=>{
 const a=file('large.jpg',500),b=file('notes.pdf',400,R),c=file('icon.png',150,T),d=file('other.webp',500,G);
 const data=new Map([a,b,c,d].map((f,i)=>[f.url,Buffer.alloc(f.size,i+1)])),budgets=[];
 const result=await prepareMirrorPost(message(a,b,c,d),{max:1000,read:async url=>data.get(url),fitImage:async(bytes,format,budget)=>{
  budgets.push([format,budget]);return bytes.subarray(0,format==='jpeg'?budget-10:budget);
 }});
 assert.deepEqual(budgets,[['jpeg',225],['webp',235]]);
 assert.deepEqual(result.files.map(f=>[f.name,f.attachment.length]),[[a.name,215],[b.name,400],[c.name,150],[d.name,235]]);
 assert.deepEqual(result.files[1].attachment,data.get(b.url));assert.deepEqual(result.files[2].attachment,data.get(c.url));
});

test('a file that cannot be re-encoded is preserved if another image can make room for it',async()=>{
 const a=file('photo.png',600),b=file('animation.png',700,T),budgets=[];
 const result=await prepareMirrorPost(message(a,b),{max:1000,read:async url=>Buffer.alloc(url===a.url?600:700),fitImage:async(bytes,_format,budget)=>{
  budgets.push(budget);return bytes.length===700?null:bytes.subarray(0,budget);
 }});
 assert.deepEqual(budgets,[500,500,300]);assert.deepEqual(result.files.map(f=>f.attachment.length),[300,700]);
});

test('an impossible PDF or source input cap rejects before any download; failed conversions and reads keep the thread held',async()=>{
 const read=()=>assert.fail('must not download');
 for(const [attachment,kind] of [[file('video.mp4',MIRROR_UPLOAD_LIMIT+1),'bytes'],[file('huge.jpg',mirrorImageInputLimit+1),'imageInput']]){
  await assert.rejects(prepareMirrorPost(message(attachment),{read}),e=>e.kind===kind&&e.post===T);
 }
 const bad=file('fake.jpg',100);
 await assert.rejects(prepareMirrorPost(message(bad),{max:80,read:()=>Buffer.alloc(100)}),e=>e.kind==='imageFit');
 await assert.rejects(prepareMirrorPost(message(bad),{max:80,read:()=>{throw Error('private');}}),e=>e.kind==='imageRead'&&!e.message.includes('private'));
 await assert.rejects(prepareMirrorPost(message(bad),{max:80,read:()=>Buffer.alloc(99)}),e=>e.kind==='fileSize');
});

test('JPEG keeps full oriented resolution and seeks a high-quality encoding just below the real byte limit',async()=>{
 const original=await pixels(380,260).jpeg({quality:98,chromaSubsampling:'4:4:4'}).withMetadata({orientation:6}).toBuffer();
 const budget=Math.floor(original.length*.72),output=await fitMirrorImage(original,'jpeg',budget);
 assert.ok(output&&output.length<=budget&&output.length>budget*.95);
 const m=await sharp(output).metadata();assert.deepEqual([m.width,m.height],[260,380]);assert.equal(m.orientation,undefined);
 assert.deepEqual(await fitMirrorImage(original,'jpeg',budget),output);
});

test('a transparent PNG which fits losslessly keeps its pixel and alpha values at full resolution',async()=>{
 const raw=noise(100,64,4),png=await sharp(raw,{raw:{width:100,height:64,channels:4}}).png().toBuffer();
 const original=padPng(png,png.length+6000),out=await fitMirrorImage(original,'png',png.length+500);
 assert.ok(out);assert.deepEqual(await sharp(out).raw().toBuffer(),raw);
});

test('animated GIF and WebP keep frame count, durations, loop and alpha while shrinking',async()=>{
 const width=125,height=80,frames=3,raw=noise(width,height*frames,4);
 for(let i=3;i<raw.length;i+=4)raw[i]=i%7?255:0;
 for(const format of ['gif','webp']){
  const pipeline=sharp(raw,{raw:{width,height:height*frames,channels:4,pageHeight:height}});
  const animation={delay:[100,170,260],loop:2};
  const original=await (format==='gif'?pipeline.gif(animation):pipeline.webp({...animation,lossless:true})).toBuffer();
  const budget=Math.floor(original.length*.76),output=await fitMirrorImage(original,format,budget);
  assert.ok(output&&output.length<=budget,format);
  const meta=await sharp(output,{animated:true}).metadata();assert.equal(meta.pages,frames);assert.equal(meta.loop,2);assert.deepEqual(meta.delay,animation.delay);assert.equal(meta.hasAlpha,true);
 }
});

test('static AVIF fits within the budget and keeps its format',async()=>{
 const original=await pixels(150,120).avif({quality:95,effort:0}).toBuffer(),limit=Math.floor(original.length*.78);
 const result=await fitMirrorImage(original,'avif',limit);assert.ok(result&&result.length<=limit);
 assert.equal((await sharp(result).metadata()).compression,'av1');
});

test('the detector checks the image container and refuses to turn animated PNGs or non-images into stills',async()=>{
 const png=await pixels(20,10).png().toBuffer(),actl=Buffer.alloc(20);actl.writeUInt32BE(8);actl.write('acTL',4);actl.writeUInt32BE(2,8);
 const animated=Buffer.concat([png.subarray(0,33),actl,png.subarray(33)]);assert.equal(matchesMirrorImage(animated,'png'),false);
 assert.equal(await fitMirrorImage(animated,'png',100),null);assert.equal(await fitMirrorImage(Buffer.from('<svg>image</svg>'),'jpeg',100),null);
 assert.equal(mirrorImageFormat({name:'cover.JPG',contentType:'application/pdf'}),null);
 assert.equal(mirrorImageFormat({name:'SPOILER_photo.JPEG',contentType:'application/octet-stream'}),'jpeg');
 assert.equal(mirrorImageFormat({name:'photo',contentType:'image/webp; charset=binary'}),'webp');
});

test('repair verifies encoded bytes and rejects a different same-size image',async()=>{
 const original=await pixels(210,140).jpeg({quality:98}).toBuffer(),budget=Math.floor(original.length*.8),source=message(file('a.jpg',original.length));
 const options={max:budget,read:async()=>original},sent=await prepareMirrorPost(source,options),wanted=await prepareMirrorPost(source,options);
 const bytes=sent.files[0].attachment,actual=message(file('a.jpg',bytes.length));
 assert.equal(await mirrorPostMatches(actual,wanted,{read:async()=>bytes}),true);
 const changed=Buffer.from(bytes);changed[changed.length-3]^=1;
 assert.equal(await mirrorPostMatches(actual,wanted,{read:async()=>changed}),false);
});

test('shutdown aborts a large image read and leaves no partial forum or uncertain send',async()=>{
 const f=await mirrorFixture(),entered=Promise.withResolvers();
 f.first.attachments=map([file('large.png',MIRROR_UPLOAD_LIMIT+1)]);
 const mirror=createThreadMirror({...f,readAttachment:(_url,{signal})=>new Promise((_resolve,reject)=>{
  entered.resolve();signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
 })});
 const work=mirror.thread(f.thread);await entered.promise;await mirror.close();await work;
 assert.equal(f.link().operation,null);assert.equal(f.link().held,undefined);assert.deepEqual(f.link().threads,{});
});

test('spare capacity from the last attachment restores an earlier original or improves its quality',async()=>{
 for(const firstSize of [600,1200]){
  const a=file('earlier.jpg',firstSize),b=file('last.png',1500,R),used=[];
  const result=await prepareMirrorPost(message(a,b),{max:1000,read:async url=>Buffer.alloc(url===a.url?firstSize:1500),fitImage:async(bytes,format,budget)=>{
   used.push([format,budget]);return format==='png'?Buffer.alloc(100):bytes.subarray(0,budget);
  }});
  assert.deepEqual(result.files.map(f=>f.attachment.length),[firstSize===600?600:900,100]);
  assert.deepEqual(used,firstSize===600?[['jpeg',500],['png',500]]:[['jpeg',500],['png',500],['jpeg',900]]);
 }
});

test('an optional quality upgrade keeps the fitting image when a second CDN read fails',async()=>{
 for(const firstSize of [600,1200]){
  const first=file('earlier.jpg',firstSize),last=file('last.png',1500,R);
  let reads=0;
  const result=await prepareMirrorPost(message(first,last),{
   max:1000,read:async url=>{
    if(url===last.url)return Buffer.alloc(last.size);
    if(++reads>1)throw Error('temporary CDN error');
    return Buffer.alloc(first.size);
   },
   fitImage:async(bytes,format,budget)=>format==='png'?Buffer.alloc(100):bytes.subarray(0,budget),
  });
  assert.equal(reads,2);
  assert.deepEqual(result.files.map(f=>f.attachment.length),[500,100]);
 }
});

test('failed image conversion retains a v7.5.5-compatible hold, displays its cause and clears it after a fix',async()=>{
 const f=await mirrorFixture(),attachment=file('art.jpg',MIRROR_UPLOAD_LIMIT+1);f.first.attachments=map([attachment]);
 const mirror=createThreadMirror({...f,readAttachment:async()=>Buffer.alloc(attachment.size)});
 await mirror.thread(f.thread);
 assert.deepEqual(f.link().held[T],{kind:'bytes',channel:T,post:T,waiting:[T],amount:attachment.size});
 assert.deepEqual(f.link().imageIssues,{[T]:'imageFit'});assert.equal(f.link().operation,null);
 assert.equal(f.link().state,'active');assert.deepEqual(f.link().threads,{});
 f.first.attachments.clear();await mirror.message(f.first);
 assert.equal(f.link().held,undefined);assert.equal(f.link().imageIssues,undefined);
});

test('an oversized post waits for the native image slot before downloading and can cancel while queued',async()=>{
 const release=Promise.withResolvers(),hold=withImageWorker(()=>release.promise);
 try{
  assert.equal(imageWorkerBusy(),true);
  const controller=new AbortController(),source=message(file('large.png',200));
  const queued=prepareMirrorPost(source,{max:100,signal:controller.signal,read:()=>assert.fail('queued image read')});
  const quick=await prepareMirrorPost(message(file('under.png',80)),{max:100,read:()=>Buffer.alloc(80)});
  assert.equal(quick.files[0].attachment.length,80);
  controller.abort();await assert.rejects(queued);
 }finally{release.resolve();await hold;}
 assert.equal(imageWorkerBusy(),false);
});

test('an uncertain compressed edit is verified from the actual upload without re-encoding or resending it',async()=>{
 const f=await mirrorFixture(),original=await sharp({create:{width:2100,height:1800,channels:3,background:'#8989be'}}).png({compressionLevel:0}).toBuffer();
 assert.ok(original.length>MIRROR_UPLOAD_LIMIT);
 const attachment=file('scene.png',original.length);let published,edits=0,reads=0;
 const mirror=createThreadMirror({...f,readAttachment:async url=>{
  if(url===attachment.url){reads++;return original;}return published;
 }});
 await mirror.message(f.message);
 const target=f.b.g.channels.cache.get(f.link().threads[T]),mapped=f.link().messages[M];
 target.onMessageEdit=()=>{edits++;throw Error('lost acknowledgement');};
 f.message.attachments=map([attachment]);await mirror.message(f.message);
 const op=f.link().operation;assert.equal(op.kind,'edit');assert.match(op.fileDigest,/^[a-f0-9]{64}$/);
 const copied=target.messages.cache.get(mapped).files[0].attachment;
 published=Buffer.from(copied);published[0]^=1;
 await assert.rejects(mirror.repair(f.id));assert.deepEqual(f.link().operation,op);
 published=copied;await mirror.repair(f.id);await mirror.resume(f.id);
 assert.equal(edits,1);assert.equal(reads,1);assert.equal(f.link().messages[M],mapped);assert.equal(f.link().operation,null);
});
