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
export function describePostLimit(h){
 if(h.unavailable)return '元スレッドを開けません。Botと連携作成者の閲覧権限を確認してください';
 const unit={body:'文字',embeds:'件',files:'件',bytes:'バイト'}[h.kind];
 return postLimits[h.kind]+(unit&&h.amount!==undefined?`（${h.amount.toLocaleString('ja-JP')}${unit}）`:'');
}
export const linkLimits={
 threads:'同期スレッド数の上限（200件）',
 messages:'同期投稿数の上限（2,000件）',
 queue:'処理待ちの上限（100件）。投稿や削除が落ち着いてから再開してください。',
 held:'保留記録の上限。対象の元投稿を修正してから再開してください。',
};
export function validMirrorLimits(link,snowflake){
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
