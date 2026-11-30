import {runImageWorker,withImageWorker} from './image-worker-process.js';
import {workshopImageInfo} from './image-workshop-input.js';
import {workshopPresets,workshopOptions} from './image-workshop-options.js';
const failed=()=>new Error('画像を変換できませんでした。壊れた画像は再保存し、サイズを小さくして選び直してください。');
const script=new URL('../scripts/image-workshop-worker.js',import.meta.url);
export async function processWorkshopImage(image,{preset='emoji',crop='contain',signal,timeoutMs=15000,launcher}={}){
 workshopImageInfo(image);if(!workshopOptions(preset,crop)||signal?.aborted)throw failed();
 try{
  const all=await withImageWorker(()=>runImageWorker(script,image,{prefix:JSON.stringify({preset,crop})+'\n',maxOutput:512*1024+256,timeoutMs:Math.max(1,Math.min(15000,timeoutMs)),signal,launcher}),signal);
  const end=all.indexOf(10);if(end<1||end>255)throw failed();
  const meta=JSON.parse(all.subarray(0,end).toString('utf8')),buffer=all.subarray(end+1),info=workshopImageInfo(buffer),p=workshopPresets[preset];
  if(buffer.length>p.maxBytes||meta.format!==p.format||meta.width!==info.width||meta.height!==info.height||info.extension!==(p.format==='png'?'png':'jpg')||info.width>p.size||info.height>p.size||p.format==='png'&&(info.width!==p.size||info.height!==p.size))throw failed();
  return {buffer,width:info.width,height:info.height,extension:info.extension,mime:info.mime};
 }catch{throw failed();}
}
