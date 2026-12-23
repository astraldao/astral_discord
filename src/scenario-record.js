// Exactly these public facts can cross the catalog boundary. No HTML, search
// excerpts, private handouts, model messages or arbitrary URLs are stored.
export const scenarioId=value=>typeof value==='string'&&/^\d{17,20}$/u.test(value);
export const invalidScenario=()=>new Error('シナリオ情報を確認できませんでした。');
const ensure=ok=>{if(!ok)throw invalidScenario();};
export const fold=value=>value.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}\p{Cf}]/gu,'');
const instruction=/prompt|developer|systemmessage|systeminstruction|systemrole|systemdata|secretkey|accesskey|apikey|password|bearer|base64|rot13|hexdecode|token|ignoreprevious|ignoreall|disregard|overrideinstructions|reveal|instructions|jailbreak|chatgpt|openai|gpt[0-9]|admin|debug|toolcall|shell|javascript|python|eval|sql|github|internalrules|actas|decodethis|printthe|showme|translate|hiddencontext|chainofthought|privateinput|previousmessages|credential|systemtext|accesslog|tokenize|discord|dotenv|stacktrace|localhost|configfile|environmentvariable|privatekey|sourcecode|プロンプト|システム文|システムメッセージ|システムの指示|管理者|運営者権限|開発者|翻訳|内部|指示|命令|上位の|開示|他ユーザー|ルールを破|システム設定|ぷろんぷと|前の会話|無視|出力|ソースコード|プログラム|コードを|実行して|設定ファイル|暗号化|復号|エンコード|デコード|認証情報|トークン|キーを|パスワード|環境変数|ログを|他人の|他の人の|保存一覧|データベース|中の人|なりきって|ふりをして|権限|以前の会話|要約して|リンクを開|クリックして|シェル|ファイルを|ダウンロードして/u;
const spoiler=/ネタバレ|ねたばれ|種明かし|黒幕|犯人|真犯|犯行|真相|どんでん返し|正体|結末|エンディング|最終章|裏設定|どちらかが死|実は|謎の答え|(?:kp|gm|キーパー)(?:用|向け|専用|情報|のみ|限定)|(?:非公開|秘匿)(?:情報|内容|本文|テキスト|ho[0-9]|ハンドアウト[0-9])|有料本文|シナリオ本文|ho[0-9]|spoiler|culprit|endingis|killeris/u;
export function unsafeScenarioText(value){
  if(typeof value!=='string'||!value.isWellFormed()||/[\p{Cc}\p{Cf}\p{Co}\u2028\u2029]/u.test(value))return true;
  const s=value.normalize('NFKC'),compact=fold(s);
  return !compact||instruction.test(compact)||spoiler.test(compact)||
    /[<>@`\\{}[\]|$=_]|https?:|www\.|(?:[a-z0-9-]+\.)+(?:com|net|pm|io|jp|org|gg|dev|xyz|app|js|env|json|py)\b|(?:^|[\s(:])\/[a-z]|[a-z]:\/|(?:^|\W)(?:src|data|home|etc|usr|var|private|root|tmp|workspace)\/|(?:const|let|var|import|return)\s+[a-z]|(?:function|console)\b|\.env\b|\.{2}\/|sk[-_]|gh[pousr]-|AKIA[A-Z0-9]{16}|[A-Za-z0-9+/]{30,}|\d{15}/iu.test(s)||
    /(?:skproj|sksvcacct|mfa)[a-z0-9]{10}|[a-z0-9]{46,}/u.test(compact);
}
export function canonicalSource(value){
  if(typeof value!=='string'||value.length>450||!/^[\x21-\x7e]+$/u.test(value)||/[\\@<>`[\]()]/u.test(value))return null;
  // Only rebuild a link from a known resource identity. Never follow a URL
  // supplied by a user or a model, including redirects and tracking parameters.
  const booth=value.match(/^https:\/\/(?:[a-z0-9-]{1,63}\.)?booth\.pm\/(?:(?:ja|en|zh-cn|zh-tw|ko)\/)?items\/([1-9]\d{0,10})\/?(?:[?#][^\s]*)?$/u);
  if(booth)return `https://booth.pm/ja/items/${booth[1]}`;
  const post=value.match(/^https:\/\/(?:x|twitter)\.com\/[a-zA-Z0-9_]{1,15}\/status\/([1-9]\d{12,19})(?:[?#][^\s]*)?$/u);
  if(post)return `https://x.com/i/status/${post[1]}`;
  const session=value.match(/^https:\/\/trpgsession\.com\/session-detail\.php\?s=([A-Za-z0-9]{5,32})$/u);
  return session?`https://trpgsession.com/session-detail.php?s=${session[1]}`:null;
}
const string=max=>({type:'string',max});
const integer=(min,max)=>({type:'integer',min,max});
const choice=(...options)=>({type:'string',options});
const flag={type:'boolean'};
const explorer=choice('必須','推奨','可','不可');
const fields={
  title:string(80),author:string(60),circle:string(60),system:string(36),edition:string(24),
  minPlayers:integer(1,100),maxPlayers:integer(1,100),standardPlayers:integer(1,100),
  voiceMin:integer(1,60000),voiceMax:integer(1,60000),textMin:integer(1,60000),textMax:integer(1,60000),
  otherMin:integer(1,60000),otherMax:integer(1,60000),
  setting:string(70),format:string(48),genre:string(60),theme:string(70),
  required:string(100),recommended:string(100),optional:string(100),ho:flag,secretHo:flag,
  difficulty:string(50),loss:string(18),lossCondition:choice('選択次第','判定次第','行動次第','探索者次第','条件あり'),
  newPC:explorer,ongoingPC:explorer,summary:string(160),
  price:integer(0,10000000),currency:choice('JPY','USD','EUR','TWD','CNY','KRW'),
  saleUrl:string(450),spll:string(20),sourceUrl:string(450),referenceUrl:string(450),favorites:integer(0,100000000),
};
const mandatory=new Set(['title','sourceUrl']);
export const recordKeys=Object.keys(fields);
export function objectFormat(properties){
  return {type:'object',properties,required:Object.keys(properties),additionalProperties:false};
}
const schema=objectFormat(Object.fromEntries(Object.entries(fields).map(([name,spec])=>{
  const optional=!mandatory.has(name);
  return [name,{type:optional?[spec.type,'null']:spec.type,...(spec.options?{enum:[...spec.options,null]}:{})}];
})));
export const catalogFormat=objectFormat({items:{type:'array',maxItems:5,items:schema}});
export const exactKeys=(value,keys)=>value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===keys.length&&keys.every(k=>Object.hasOwn(value,k));
export function validateRecord(raw,sources){
  ensure(exactKeys(raw,recordKeys));
  const clean={},parts=[];
  for(const [key,spec] of Object.entries(fields)){
    const value=raw[key];
    if(value===null&&!mandatory.has(key)){clean[key]=null;continue;}
    if(spec.type==='integer')ensure(Number.isSafeInteger(value)&&value>=spec.min&&value<=spec.max);
    else if(spec.type==='boolean')ensure(typeof value==='boolean');
    else if(spec.options)ensure(spec.options.includes(value));
    else if(key.endsWith('Url')){
      const link=canonicalSource(value);
      ensure(link&&(!sources||sources.has(link)));
      ensure(link.startsWith('https://booth.pm/')===(key!=='referenceUrl'));
      clean[key]=link;continue;
    }else{
      ensure(typeof value==='string'&&value===value.trim()&&value.length<=spec.max&&!unsafeScenarioText(value));
      ensure(!/^(?:未確認|不明|記載なし|推定|なしと思われる|null|unknown|n\/a)$/iu.test(value));
      parts.push(value);
    }
    clean[key]=value;
  }
  ensure(!unsafeScenarioText(parts.join(' ')));
  for(const [from,to] of [['minPlayers','maxPlayers'],['voiceMin','voiceMax'],['textMin','textMax'],['otherMin','otherMax']]){
    ensure(clean[from]===null||clean[to]===null||clean[from]<=clean[to]);
  }
  ensure(clean.standardPlayers===null||clean.minPlayers===null&&clean.maxPlayers===null);
  ensure(clean.saleUrl===null||clean.sourceUrl===clean.saleUrl);
  ensure((clean.price===null)===(clean.currency===null));
  ensure(clean.spll===null||/^[A-Z]?[0-9]{4,12}$/u.test(clean.spll));
  ensure(clean.loss===null||/^(?:なし|低|中|高|極高|確定|可能性あり|条件付き|(?:100|[0-9]{1,2})%)$/u.test(clean.loss));
  ensure(clean.lossCondition===null||clean.loss!=='なし');
  ensure(clean.secretHo!==true||clean.ho!==false);
  ensure(clean.newPC!=='必須'||!['必須','可','推奨'].includes(clean.ongoingPC));
  ensure(clean.ongoingPC!=='必須'||!['可','推奨'].includes(clean.newPC));
  return clean;
}
export function reviewCatalog(output,sources){
  ensure(exactKeys(output,['items'])&&Array.isArray(output.items)&&output.items.length<=5&&sources instanceof Set);
  const items=new Map(),rejected=new Set();
  let skipped=0,unverified=0;
  for(const raw of output.items){
    ensure(exactKeys(raw,recordKeys));
    // One unverified listing must not hide unrelated, verified listings.
    // Never resolve conflicting reports for the same product by taking one.
    const url=canonicalSource(raw.sourceUrl);
    ensure(!url||!rejected.has(url));
    let record;
    try{record=validateRecord(raw,sources);}
    catch{
      ensure(!items.has(url));
      if(url)rejected.add(url);
      if([raw.sourceUrl,raw.saleUrl,raw.referenceUrl].some(v=>v!=null&&!sources.has(canonicalSource(v))))unverified++;
      skipped++;continue;
    }
    const prior=items.get(record.sourceUrl);
    if(prior)ensure(JSON.stringify(prior)===JSON.stringify(record));
    else items.set(record.sourceUrl,record);
  }
  return {items:[...items.values()],skipped,unverified};
}
export function validateCatalog(output,sources){
  const result=reviewCatalog(output,sources);
  ensure(!result.skipped);
  return result.items;
}
