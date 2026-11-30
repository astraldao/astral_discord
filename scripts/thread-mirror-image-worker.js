import sharp from 'sharp';
import {mirrorImageInputLimit,mirrorImagePixelLimit,matchesMirrorImage} from '../src/thread-mirror-image.js';
import {MIRROR_UPLOAD_LIMIT} from '../src/thread-mirror-limits.js';

sharp.cache(false);
sharp.concurrency(1);
const [format,inputSize,targetSize]=process.argv.slice(2),size=Number(inputSize),budget=Number(targetSize);

// Keep only fitting encodings between attempts. The original is always the input of each trial.
async function measure(pipeline){
 const bytes=await pipeline.toBuffer();
 return {length:bytes.length,bytes:bytes.length<=budget?bytes:null};
}
async function highestFitting(low,high,best,encode){
 while(high-low>1){
  const mid=Math.floor((low+high)/2),candidate=await encode(mid);
  if(candidate.bytes){low=mid;best=candidate;}else high=mid;
 }
 return best.bytes;
}
async function fitDimensions(edge,fullLength,encode){
 let low=0,high=edge,best=null;
 let side=Math.max(1,Math.min(high-1,Math.floor(edge*Math.sqrt(budget/fullLength))));
 for(let attempt=0;attempt<12&&high-low>1;attempt++){
  const candidate=await encode(side);
  if(candidate.bytes){
   best=candidate.bytes;low=side;
   if(candidate.length>=budget*0.995)break;
  }else high=side;
  side=Math.floor((low+high)/2);
 }
 return best??(await encode(1)).bytes;
}

async function fit(input){
 const open=()=>sharp(input,{animated:true,limitInputPixels:mirrorImagePixelLimit,failOn:'warning',sequentialRead:true});
 const m=await open().metadata(),pages=m.pages??1,height=m.pageHeight??m.height;
 if(m.format!==(format==='avif'?'heif':format)||!m.width||!height||pages>256||
    m.width*height*pages>mirrorImagePixelLimit||Math.max(m.width,height)>16384||
    pages>1&&!['gif','webp'].includes(format)||format==='avif'&&m.compression!=='av1')return null;
 const animation={};
 if(m.delay)animation.delay=m.delay;
 if(m.loop!==undefined)animation.loop=m.loop;
 const edge=Math.max(m.width,height);
 let adaptiveFiltering=true;
 function pipeline(side){
  let d=open();if(pages===1)d=d.autoOrient();
  if(side<edge)d=d.resize({width:side,height:side,fit:'inside',withoutEnlargement:true});
  return d;
 }
 function encode(side,quality){
  let d=pipeline(side);
  switch(format){
   case 'png':
    if(m.depth==='ushort')d=d.toColourspace(m.space==='grey16'?'grey16':'rgb16');
    else if(m.space==='b-w')d=d.toColourspace('b-w');
    return measure(d.png({compressionLevel:8,adaptiveFiltering,palette:!!m.isPalette}));
   case 'gif':return measure(d.gif({...animation,reuse:true,keepDuplicateFrames:true,effort:2}));
   case 'jpeg':{
    if(m.space==='b-w')d=d.toColourspace('b-w');
    return measure(d.jpeg({quality,chromaSubsampling:m.chromaSubsampling==='4:2:0'?'4:2:0':'4:4:4'}));
   }
   case 'webp':return measure(d.webp({...animation,quality,alphaQuality:100,effort:2}));
   case 'avif':return measure(d.avif({quality,effort:0}));
  }
 }
 // Prefer preserving the decoded WebP pixels when a lossless encoding fits.
 if(format==='webp'){
  const lossless=await measure(pipeline(edge).webp({...animation,lossless:true,effort:1}));
  if(lossless.bytes)return lossless.bytes;
 }
 let full=await encode(edge,100);
 if(full.bytes)return full.bytes;
 if(format==='png'&&!m.isPalette){
  adaptiveFiltering=false;
  const plain=await encode(edge,100);
  if(plain.bytes)return plain.bytes;
  if(plain.length<full.length)full=plain;else adaptiveFiltering=true;
 }
 if(format==='png'&&m.depth==='uchar'&&!m.isPalette&&m.width*height<=8*1024*1024){
  // Try full resolution with at most two levels of error per 8-bit colour channel. Alpha stays exact.
  const {data,info}=await pipeline(edge).toColourspace('srgb').raw().toBuffer({resolveWithObject:true});
  const pixels=Buffer.allocUnsafe(data.length),channels=info.channels;
  const quantize=levels=>{
   const lut=Uint8Array.from({length:256},(_,v)=>Math.round(Math.round(v*(levels-1)/255)*255/(levels-1)));
   for(let i=0;i<data.length;i+=channels){
    pixels[i]=lut[data[i]];pixels[i+1]=lut[data[i+1]];pixels[i+2]=lut[data[i+2]];
    if(channels===4)pixels[i+3]=data[i+3];
   }
   return measure(sharp(pixels,{raw:{width:info.width,height:info.height,channels}}).png({compressionLevel:7,adaptiveFiltering:false}));
  };
  const low=await quantize(64);
  if(low.bytes)return highestFitting(64,256,low,quantize);
 }
 if(['jpeg','webp','avif'].includes(format)){
  full=await encode(edge,65);
  if(full.bytes)return highestFitting(65,100,full,q=>encode(edge,q));
 }
 return fitDimensions(edge,full.length,side=>encode(side,65));
}

try{
 if(!Number.isSafeInteger(size)||size<1||size>mirrorImageInputLimit||!Number.isSafeInteger(budget)||budget<1||budget>MIRROR_UPLOAD_LIMIT)throw new Error();
 const input=Buffer.allocUnsafeSlow(size);
 let used=0;
 for await(const chunk of process.stdin){if(chunk.length>size-used)throw new Error();chunk.copy(input,used);used+=chunk.length;}
 if(used!==size||!matchesMirrorImage(input,format))throw new Error();
 const output=await fit(input);
 if(!output||output.length>budget||!matchesMirrorImage(output,format))throw new Error();
 if(format==='gif'||format==='webp'){
  const info=b=>sharp(b,{animated:true,limitInputPixels:mirrorImagePixelLimit}).metadata();
  const before=await info(input),after=await info(output);
  if((before.pages??1)!==(after.pages??1)||(before.pages??1)>1&&
     (before.loop!==after.loop||JSON.stringify(before.delay)!==JSON.stringify(after.delay)))throw new Error();
 }
 process.stdout.write(output);
}catch{process.exitCode=1;}
