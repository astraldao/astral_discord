// Finite, local language rules: no conversation history or external text service.
const roots=['振って','ふって','フッテ','回して','まわして','転がして','ころがして','ロールして','ろーるして','して'];
const softRequests=['くれると','もらえると','いただけると'].flatMap(start=>['嬉しい','うれしい','助かる','助かります'].map(end=>start+end));
const politePositive=[...softRequests,'いただけないでしょうか','もらえないでしょうか','もらえませんでしょうか','くれませんかね','もらえませんかね','くれる','もらえる','くれますか','もらえますか','いただけますか','いただける','くれるかな','もらえるかな','くれませんか','もらえませんか','いただけませんか','もらっていい','もらってもいい','もらってもいいですか','もらっていいですか','もらってもいいかな','もらっていいかな','もらってもよいですか','もらっても大丈夫ですか','いただいてもいいですか','いただけますでしょうか'];
const politeQuestionOnly=['くんない','くれないかな','くんないかな','くれないかなぁ','もらえないかな','もらえないかなぁ','いただけないかな','くれない','もらえない','いただけない','くれません','もらえません','いただけません','もらえます','いただけます','くれます','もらってもいいです','いただいてもいい','いただいてもいいです'];
const politeQuestions=[...politePositive,...politeQuestionOnly];
const quickRequests=['オナシャス','おなしゃす','おなしゃーす','やって','振ってみよ','ふってみよ','振ってみよう','ふってみよう','ふってちょ','振ってちょ','振ってほしー','ふってほしー','お願いしまーす','おねがいしまーす','おねがいしま〜す','お願いしま〜す','たのんます','頼んます','振っといて','ふっといて','振っておいて','ふっておいて','振ってみて','ふってみて'];
const nonRollWords=/(?:ない|ません|なかった|なくて|なければ|振らな|振りませ|振るな|振らず|振らなく|ロールしな|回さな|しない|しなく|不要|禁止|やめ|例|説明|ルール|期待値|平均|確率|意味|とは|って何|場合|なら|仮に|と言|とい[うわ]|らしい|そうです|でした|振った|振りました|振っても(?!ら)|できる|可能|コード|not\b|don't\b|example\b|what\b|how\b)/iu;
export function rollText(content,{limit=1000}={}){
  if(typeof content!=='string'||content.length>limit)return null;
  const protectedFree=content.normalize('NFKC').replace(/```[\s\S]*?(?:```|$)|`[^`]*(?:`|$)|\|\|[\s\S]*?(?:\|\||$)|!?\[[^\]\n]*\]\((?:https?:\/\/|www\.)[^)\n]*(?:\)|$)/gi,' '),lines=[];
  for(const line of protectedFree.split('\n')){if(/^\s*>>>/.test(line))break;if(!/^\s*>/.test(line))lines.push(line);}
  return lines.join(' ')
    .replace(/(?:https?:\/\/|www\.|discord\.gg\/|discord(?:app)?\.com\/(?:channels|invite)\/)\S+|<(?:(?:a?:[\w]+|t):\d+(?::[tTdDfFR])?|\/[^>\n]+:\d+)>|(?<![\w.+-])[\w.+-]+@[\w.-]+\.\w+/giu,' ')
    .replace(/\s+/g,' ').trim();
}
export function requestSource(content){
  let source=rollText(content);if(!source)return null;
  if(/[「」『』"“”]/u.test(source))return null;
  const question=source.endsWith('?');
  if(source.includes('?')&&(!question||source.indexOf('?')!==source.length-1))return null;
  if(question)source=source.slice(0,-1).trimEnd();
  // Ignore punctuation only when matching the delegated phrase, never the
  // exclamation mark of a dice expression or the Saize menu prefix.
  const phrase=source.replace(/[!。]+$/u,'').trimEnd(),compact=phrase.replace(/\s+/g,'');
  const ending=(question?politeQuestions:politePositive).find(end=>phrase.endsWith(end)&&roots.some(root=>compact.endsWith(root+end)));
  if(question&&!ending)return null;
  // Only a complete delegated request licenses the polite negative question.
  // Remove its ending before the ordinary negation/permission guards run.
  if(ending)source=phrase.slice(0,-ending.length).trimEnd()+'ください';
  if(!source||nonRollWords.test(source))return null;
  return source;
}
const requests=[...quickRequests,'お願い','お願いします','おねがい','おねがいします','よろしく','頼む','たのむ','ください','下さい','くれ','くれる','もらえる','ちょうだい','ほしい','欲しい','ほしいです','欲しいです','ほしいな','欲しいな','ね','して','する','します',...roots,
  '振る','ふる','フル','振ります','ふります','回す','まわす','転がす','ころがす','roll','please'];
// Chat cheers such as いけ！1d100 are clear requests when only the formula follows; それ/これ stay ambiguous ("それは1d100").
const cheers=['いけ','行け','いっけ','いけー','いっけー','いけぇ','いっけぇ','行けー','いけいけ','おりゃー','そりゃー','うりゃー','とりゃー','えいやー','逝け','ゆけ','行くぞ','いくぞ','いくよ','行くよ','せーの','せえの','えい','えいっ','えいや','えいやっ','そりゃ','そりゃっ','おりゃ','おりゃっ','うりゃ','とりゃ','ほい','ほいっ','ほれ','くらえ','食らえ','喰らえ','どうだ','どうぞ','よし','よっしゃ','さあ','さぁ','こい','来い','でろ','出ろ','頼んだ','たのんだ','いざ','ゴー','go','ドン','どん','ぽちっ','ぽちっと','振るぞ','ふるぞ','運命の','祈って','いのって'];
const diceWords=[...new Set([...requests,'で決めよう','で決めて','できめよう','できめて','ダイス','だいす','サイコロ','さいころ','ロール','ろーる','判定','はんてい','ダメージ','だめーじ','回復','かいふく','幸運','san','技能','目星','めぼし','聞き耳','ききみみ','図書館','としょかん','アイデア','知識','回避','応急手当','説得','信用','心理学','隠密','探索','命中','攻撃','チェック','正気度','成功判定','を','で','の','に','は','じゃあ','では','次は','今回は','ちょっと','もう一度','結果','教えて','出して',...cheers].map(word=>word.toLowerCase()))];
const saizeWords=[...new Set([...requests,'を'].map(word=>word.toLowerCase()))];
const byInitial=words=>{
  const groups=new Map();
  for(const word of words){if(!groups.has(word[0]))groups.set(word[0],[]);groups.get(word[0]).push(word);}
  return groups;
};
const diceGroups=byInitial(diceWords),saizeGroups=byInitial(saizeWords);
const tails=[...quickRequests,...cheers,...roots,'お願い','お願いします','おねがい','おねがいします','よろしく','頼む','たのむ','ください','下さい','くれ','ちょうだい','ね'];
function compactWords(text){
  let compact=text.replace(/<@!?\d{17,20}>/g,' ').replace(/[\s,、。!！:：・/\[\]()]+/g,'').toLowerCase();
  const short=compact.replace(/[ー〜~]+$/u,'');
  if(short&&short!==compact&&tails.some(tail=>short.endsWith(tail.toLowerCase())))compact=short;
  return compact;
}
export function rollWords(text,{saize=false}={}){
  const compact=compactWords(text),groups=saize?saizeGroups:diceGroups;
  // Dynamic programming bounds work for overlapping words such as お願い/お願いします.
  // A repeated-alternative regexp can backtrack exponentially on a near match.
  const reachable=new Uint8Array(compact.length+1);reachable[0]=1;
  for(let i=0;i<compact.length;i++)if(reachable[i])for(const word of groups.get(compact[i])??[])if(compact.startsWith(word,i))reachable[i+word.length]=1;
  return reachable[compact.length]===1;
}
const quantities=[
  [/(?:温度|気温|室温|水温|お湯|お?風呂|お?ふろ|サウナ)$/u,/^(?:度|°c|°f)?$/u],
  [/(?:運勢|幸運度|元気度|気分|テンション|点数|得点|スコア|やる気|好感度|成功率|勝率)$/u,/^(?:点|%)?$/u],
  [/(?:hp|mp|san|str|dex|con|siz|int|pow|app|edu|ダメージ|回復量|体力|攻撃力|防御力)$/u,/^(?:点|ダメージ|hp|mp|san)?$/u],
  [/(?:時間)$/u,/^(?:秒|分|時間)?$/u],
  [/(?:回数|個数|枚数|人数)$/u,/^(?:回|個|枚|人)?$/u],
  [/(?:予算|値段|料金|金額|お小遣い|おこづかい|ごはん代|昼食代|おやつ代)$/u,/^(?:円)?$/u],
  [/(?:年齢|寿命)$/u,/^(?:歳|年)?$/u],
  [/(?:距離|長さ|身長)$/u,/^(?:cm|m|km)?$/u],
  [/(?:体重|重さ)$/u,/^(?:g|kg)?$/u],
];
export function declaredRoll(source,matches){
  if(matches.length!==1)return false;
  const m=matches[0],before=source.slice(0,m.index).replace(/<@!?\d{17,20}>/g,' ').trim().toLowerCase(),after=source.slice(m.index+m[0].length).replace(/[\s!。]+/g,'').toLowerCase();
  const label=before.match(/^([\p{L}\p{N}ー _・]{1,60}?)(?:は|が|を|=|:|→)\s*$/u)?.[1].trim();
  if(!label||/(?:ふった|ふりました|まわした|ころがした|ロールした|ろーるした|って|という|予定|つもり|報告|記事|資料|引用|記載|書[いか]|話|聞|教わ|もし|ブログ)/u.test(label))return false;
  return quantities.some(([subject,unit])=>subject.test(label)&&unit.test(after));
}

// The same fixed verb list drives requests, self-permission and past reports.
const verb=`(?:${roots.join('|')})`;
const permission=new RegExp(`${verb}(?:も)?(?:いい|良い|よい|大丈夫)`,'u');
const report=new RegExp(String.raw`(?:振った|ふった|ふりました|まわした|回した|ころがした|転がした|ロールした|ろーるした|${verb}(?:みた|くれた|もらった)|出た|出ました|だった|だっけ|でしたっけ)(?:よね|よ|ね|んだ|んだよ|んだけど|ぞ|な|わ|けど|っけ)?[。!?〜~wW笑]*$`,'u');
export function clearlyNotRoll(source){
  const compact=source.replace(/\s+/gu,'');
  if(/(?:振っ|ふっ|回し|まわし|転がし|ころがし|ロールし|ろーるし)(?:ちゃ|ては?)(?:だめ|ダメ|駄目|いかん|あかん|やめて)/u.test(compact))return true;
  if(/(?:読み方|よみかた|再掲|ってどう(?:打つ|書く|入力|やる)|の(?:設定|仕様|書式|コマンド)(?:どこ|は|って|を|の|[?。!]|$))/u.test(compact))return true;
  if(/(?:振って|ふって|回して|まわして|転がして|ころがして|ロールして|ろーるして)(?:くれて(?:ありがとう|有難う|ありがと|助かった)|おいた|おきました|くれました|もらいました)(?:ございます|ね|よ|な|です|だ|ー|〜|[。!?笑wW])*$/u.test(compact))return true;
  if(/(?:出た|出ました|だった)(?:ので|から|し|ため)(?:大?成功|失敗|ファンブル|クリティカル|セーフ|アウト)(?:した|だった|です|だよ|だ|でした)?[!。笑wW]*$/u.test(compact))return true;
  if(/[「」『』"“”]/u.test(source)||permission.test(compact)||report.test(compact)||/(?:振れる|ふれる|振れます|ふれます)/u.test(source))return true;
  if(/(?:結果|出目)\s*(?:は|が|:|→)\s*[-+]?\d+(?:点|回|です|だよ)?[\s。!笑wW]*$/u.test(source))return true;
  if(/(?:振るな|ふるな|ふらんで|振らんで|ふらず|ふりません|振り方|ふりかた|使い方|使いかた|やり方|やりかた|ってなに|って何|(?:振る|ふる)予定)/u.test(source))return true;
  if(requestSource(source))return false;
  return nonRollWords.test(source);
}
