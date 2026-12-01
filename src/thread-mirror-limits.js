// Only IDs, counts and these fixed reason keys are persisted or shown to administrators.
export const MIRROR_UPLOAD_LIMIT=10*1024*1024;
export const heldThreadLimit=200,heldPostLimit=2000;
export const postLimits={
 body:'本文が2,000文字を超えています',
 embeds:'埋め込みが10件を超えています',
 files:'添付が10件を超えています',
 bytes:'添付の合計が10 MiBを超えています',
 fileSize:'添付の容量が元投稿の記録と一致しません',
};
export const imageLimits={
 imageFit:'元の形式で10 MiB以内に圧縮できません。画像の形式・画素数を確認してください',
 imageInput:'圧縮する元画像が1枚32 MiBを超えています',
 imageRead:'元の添付を取得できませんでした',
};
const imageReasons={
 geometry:'画像の寸法・画素数が変換範囲を超えています',
 animation:'元のアニメーションを保持して圧縮できませんでした',
 format:'添付の形式と画像データが一致しないか、対応外です',
 decode:'元画像のデータを最後まで読み取れませんでした',
 engine:'サーバーの画像変換プロセスを起動・完了できませんでした',
 timeout:'画像変換が60秒以内に終わりませんでした',
 budget:'他の添付を含め、10 MiBに収まる画像を作れませんでした',
};
const dimension=n=>Number.isSafeInteger(n)&&n>0&&n<=0x7fffffff;
const imageFormats=new Set(['jpeg','png','gif','webp','avif']);
export function imageDiagnosis(reason,format,index,file){
 if(!Object.hasOwn(imageReasons,reason)||!imageFormats.has(format)||!Number.isInteger(index)||index<1||index>10)return undefined;
 return {reason,format,index,...(dimension(file.width)&&dimension(file.height)?{width:file.width,height:file.height}:{})};
}
function validDiagnosis(d){
 if(!d||typeof d!=='object'||Array.isArray(d)||Object.keys(d).some(k=>!['reason','format','index','width','height'].includes(k)))return false;
 return typeof d.reason==='string'&&!!imageDiagnosis(d.reason,d.format,d.index,d)&&
  (d.width===undefined&&d.height===undefined||dimension(d.width)&&dimension(d.height));
}
export function describePostLimit(h,detail,diagnosis){
 if(h.unavailable)return '元スレッドを開けません。Botと連携作成者の閲覧権限を確認してください';
 if(h.kind==='bytes'&&detail==='imageFit'&&validDiagnosis(diagnosis)){
  const size=diagnosis.width?`・${diagnosis.width.toLocaleString('ja-JP')}×${diagnosis.height.toLocaleString('ja-JP')} px`:'';
  return `添付${diagnosis.index}（${diagnosis.format.toUpperCase()}${size}） · ${imageReasons[diagnosis.reason]}`;
 }
 if(h.kind==='bytes'&&Object.hasOwn(imageLimits,detail))return imageLimits[detail]+(h.amount!==undefined?`（元の合計 ${h.amount.toLocaleString('ja-JP')}バイト）`:'');
 const unit={body:'文字',embeds:'件',files:'件',bytes:'バイト'}[h.kind];
 return postLimits[h.kind]+(unit&&h.amount!==undefined?`（${h.amount.toLocaleString('ja-JP')}${unit}）`:'');
}
export const linkLimits={
 threads:'同期スレッド数の上限（200件）',
 messages:'同期投稿数の上限（2,000件）',
 queue:'処理待ちの上限（100件）。投稿や削除が落ち着いてから再開してください。',
 held:'保留記録の上限。対象の元投稿を修正してから再開してください。',
};
// v7.5.5 reads the same 'bytes' hold on rollback. It ignores this optional per-link detail.
export function updateImageIssues(link,post,detail,diagnosis){
 if(!link.imageIssues&&!link.imageDiagnostics&&!detail)return;
 const held=new Set(Object.values(link.held??{}).filter(h=>h.kind==='bytes').map(h=>h.post));
 for(const [key,value] of [['imageIssues',detail],['imageDiagnostics',diagnosis]]){
  if(value)(link[key]??={})[post]=value;
  else if(post&&link[key])delete link[key][post];
  if(!link[key])continue;
  for(const id of Object.keys(link[key]))if(!held.has(id)||key==='imageDiagnostics'&&link.imageIssues?.[id]!=='imageFit')delete link[key][id];
  if(!Object.keys(link[key]).length)delete link[key];
 }
}
export function validMirrorLimits(link,snowflake){
 if(link.imageDiagnostics!==undefined){
  const details=link.imageDiagnostics;
  if(!details||typeof details!=='object'||Array.isArray(details)||Object.keys(details).length>heldThreadLimit||
     !Object.entries(details).every(([id,d])=>snowflake(id)&&validDiagnosis(d)))return false;
 }
 if(link.imageIssues!==undefined){
  const issues=link.imageIssues;
  if(!issues||typeof issues!=='object'||Array.isArray(issues)||Object.keys(issues).length>heldThreadLimit||
     !Object.entries(issues).every(([id,reason])=>snowflake(id)&&typeof reason==='string'&&Object.hasOwn(imageLimits,reason)))return false;
 }
 if(link.limit!==undefined&&(typeof link.limit!=='string'||!Object.hasOwn(linkLimits,link.limit)))return false;
 if(link.held===undefined)return true;
 if(!link.held||typeof link.held!=='object'||Array.isArray(link.held))return false;
 const entries=Object.entries(link.held);
 if(entries.length>heldThreadLimit)return false;
 let count=0;
 return entries.every(([thread,h])=>{
  if(!snowflake(thread)||!h||typeof h!=='object'||Array.isArray(h))return false;
  if(typeof h.kind!=='string'||!Object.hasOwn(postLimits,h.kind)||!snowflake(h.post))return false;
  if(h.channel!==thread&&!(h.channel===link.source&&h.post===thread))return false;
  if(Object.keys(h).some(k=>!['kind','post','channel','waiting','amount','unavailable'].includes(k)))return false;
  if(h.unavailable!==undefined&&h.unavailable!==true)return false;
  if(h.amount!==undefined&&(!Number.isSafeInteger(h.amount)||h.amount<0))return false;
  if(!Array.isArray(h.waiting))return false;
  count+=h.waiting.length;
  return count<=heldPostLimit&&h.waiting.includes(h.post)&&h.waiting.every(snowflake)&&new Set(h.waiting).size===h.waiting.length;
 });
}
