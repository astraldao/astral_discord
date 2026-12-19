import {diceExpressions,requestFromExpressions,pureDiceRequest,diceRequest,saizeRequest} from './dice-request.js';
import {rollText,rollWords,clearlyNotRoll} from './roll-intent.js';
import {advancedRollCandidate} from './dice-expression.js';
export const diceHelpMessage='1D100・3D10など、振りたいダイスの式を付けて投稿してください。サイゼロールも使えます。';
const related=source=>/(?:サイゼロール|ダイス(?![ケけキき])|だいす(?![きキけケ])|サイコロ(?![ジじ]|ステーキ)|さいころ(?![じジ]|ステーキ)|(?<!スク)ロール(?=$|[!?？。、\s]|を|で|の|に|は|が|って|して|お願い|おねがい|ふって|振って|ください))/u.test(source);
const tooLong=text=>text.length>=30&&(text.length>2*29||[...text].length>=30);
const roleContext=/(?:(?:シナモン|バター|テーブル|パン|チョコ|スイス|恵方|トイレット|キッチン)ロール|ロール(?:を|の|が|は)?(?:付与|付け|つけ|外し|はずし|削除|設定|変更|管理|追加|ください|下さい|欲しい|ほしい|権限|作成|取得|色|もらえ|貰え|プレイ)|(?:サーバー|管理者|権限|参加者|認証|通知|自動|リアクション)(?:の)?ロール|(?:ダイス|サイコロ|ロール)(?:bot|ボット)(?:の|を|が)?(?:設定|権限|招待|導入|追加|停止|起動))/iu;
// One route for the chat handler, the API guard and the local admin preview.
// Only the preview reason is safe to retain. Never retain a route with its input.
function classify(content){
  if(typeof content!=='string'||content.length>8000)return 'length';
  const visible=content.replace(/<@!?\d{17,20}>|<@&\d{17,20}>|<#\d{17,20}>/g,' ').trim();
  const normalized=visible.normalize('NFKC'),hasFormula=/\d[dD]\d/u.test(normalized);
  const pure=hasFormula?pureDiceRequest(normalized):null;
  if(pure)return {kind:'local',request:pure};
  if(tooLong(visible))return 'length';
  if(!hasFormula&&!/(?:ダイス|だいす|サイコロ|さいころ|ロール)/u.test(normalized))return 'unrelated';
  const source=rollText(visible);if(!source)return 'protected';
  const matches=diceExpressions(source),advanced=advancedRollCandidate(source),hasSaize=source.includes('サイゼロール');
  if(!matches.length&&!advanced&&(!related(source)||(!hasSaize&&(roleContext.test(source.replace(/\s+/gu,''))||/^ロール\s*(?:を\s*)?(?:お願い|おねがい)(?:します)?[!。]*$/u.test(source)))))return 'unrelated';
  const local=saizeRequest(source)??diceRequest(source);if(local)return {kind:'local',request:local};
  if(clearlyNotRoll(source))return 'nonrequest';
  if(!matches.length&&!hasSaize&&rollWords(source)&&/(?:振って|ふって|振っといて|ふっといて|回して|まわして|転がして|ころがして|ロールして|ろーるして|お願い|おねがい|roll)/iu.test(source))return {kind:'local',request:{error:diceHelpMessage}};
  // NFKC may expand a single character. Apply the provider limit to the result too.
  if(tooLong(source))return 'length';
  if(/(?<!\d)\d{17,20}(?!\d)/u.test(source))return 'protected';
  const request=hasSaize&&(matches.length||advanced)?{error:'通常ダイスかサイゼロールのどちらかを、1投稿ずつ依頼してください。'}:hasSaize?{kind:'saize',...(/(?<!!)!(?=サイゼロール)/u.test(source)?{showMenu:true}:{})}:advanced?advanced.request:matches.length?requestFromExpressions(matches):{error:diceHelpMessage};
  return {kind:'judge',text:source.replace(/(?<=\d)D(?=\d)/gu,'d'),request};
}
export function routeDiceMessage(content){
  const result=classify(content);
  return typeof result==='string'?null:result;
}
export function diceMessagePreview(content){
  const result=classify(content);
  if(typeof result==='string')return result;
  if(result.kind==='judge')return result.request.error?'judge-guide':'judge';
  return result.request.error?'guide':'local';
}
