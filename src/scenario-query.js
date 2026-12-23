import {unsafeScenarioText,fold} from './scenario-record.js';

// User sentences are never forwarded. Extract numbers, finite public tags and
// (only if quoted) a short title. Keep the resulting preferences, not the chat.
const patterns={
  system:[['CoC',/coc|クトゥルフ|クトゥルー/u],['エモクロア',/エモクロア/u],['シノビガミ',/シノビガミ/u],['インセイン',/インセイン|insane/u],['ソード・ワールド',/ソード.?ワールド|ソドワ|sw2/u],['ダブルクロス',/ダブルクロス|ダブクロ|dx3/u],['マーダーミステリー',/マダミス|マーダーミステリー/u],['D&D',/d&d|ダンジョンズ/u],['ネクロニカ',/ネクロニカ/u],['マギカロギア',/マギカロギア/u]],
  setting:[['現代日本',/現代日本|現代の日本/u],['大正',/大正/u],['昭和',/昭和/u],['現代',/現代|今の時代/u],['日本',/日本(?!語)/u],['英国',/英国|イギリス/u],['米国',/米国|アメリカ/u],['学園',/学園|学校/u],['孤島',/孤島/u],['宇宙',/宇宙/u],['山村',/山村/u],['病院',/病院/u],['近未来',/近未来/u],['中世',/中世/u],['異世界',/異世界/u],['京都',/京都/u],['東京',/東京/u],['海',/海辺|海が|海を/u]],
  format:[['半クローズド',/半クローズド/u],['クローズド',/クローズド|閉鎖空間/u],['シティ',/シティ|街中を/u],['タイマン',/タイマン|マンツーマン/u],['ソロ',/ソロ|一人で/u],['キャンペーン',/キャンペーン/u]],
  genre:[['ホラー',/ホラー|こわい|怖い/u],['ミステリー',/ミステリ|推理/u],['ファンタジー',/ファンタジー/u],['コメディ',/コメディ|ギャグ|笑える/u],['恋愛',/恋愛/u],['SF',/sf/u],['サスペンス',/サスペンス/u],['青春',/青春/u]],
  theme:[['RP重視',/rp重視|ロールプレイ重視|対話中心/u],['戦闘なし',/戦闘(?:は)?(?:なし|無し|のない|無しで)/u],['戦闘',/戦闘|バトル/u],['謎解き',/謎解き/u],['うちよそ',/うちよそ/u],['音楽',/音楽/u],['星',/星空|星が|星を/u],['和風',/和風/u],['エモ',/エモい|エモ系/u],['しっとり',/しっとり/u],['日常',/日常/u]],
  difficulty:[['初心者',/初心者|初めてでも|入門/u],['高難易度',/高難易度|難易度高/u]],
};
const none='(?:なし|無し|ない|無い|なく|無く|のない|の無い|不要|抜き|避け|いらない|苦手|嫌|禁止)';
const digits='〇一二三四五六七八九十';
const numberWords=s=>s.replace(/([一二三四五六七八九十])(?=人|名|pl|版|時間)/gu,x=>String(digits.indexOf(x))).replace(/ふたり/gu,'2人').replace(/ひとり/gu,'1人');
const noSecret=new RegExp(`秘匿(?:ho|ハンドアウト)?(?:は|が|を|も)?${none}`,'u');
const noHo=new RegExp(`(?:ho|ハンドアウト)(?:は|が|を|も)?${none}`,'u');
const reset=[
  [/人数(?:は|の)?(?:不問|問わない|指定なし|制限なし)/u,['players','playersTo','fixed']],
  [/(?:予算|金額|価格)(?:は|の)?(?:不問|問わない|指定なし|制限なし|上限なし|なし|気にしない)/u,['budget']],
  [/時間(?:は|の)?(?:不問|問わない|指定なし|制限なし|上限なし|気にしない)/u,['minMinutes','maxMinutes','mode']],
  [/版(?:は|の)?(?:不問|問わない|指定なし|どちらでも)/u,['edition']],
  [/ロスト(?:率)?(?:は|の)?(?:不問|問わない|指定なし|気にしない)/u,['loss','maxLoss']],
  [/(?:秘匿)?(?:ho|ハンドアウト)(?:は|の)?(?:不問|問わない|指定なし|どちらでも)/u,['ho','secretHo']],
  [/舞台(?:は|の)?(?:不問|問わない|指定なし|どこでも)/u,['setting']],
  [/(?:システム|ルール)(?:は|の)?(?:不問|問わない|指定なし|何でも)/u,['system','edition']],
  [/(?:形式|舞台形式)(?:は|の)?(?:不問|問わない|指定なし|何でも)/u,['format']],
  [/(?:新規|継続|探索者)(?:は|の)?(?:不問|問わない|指定なし|どちらでも)/u,['pc','pcRule']],
  [/ジャンル(?:は|の)?(?:不問|問わない|指定なし|何でも)/u,['genre']],
];
export function parseScenarioQuery(value,previous={}){
  if(typeof value!=='string'||!value.trim()||value.length>240||unsafeScenarioText(value))return null;
  const text=value.normalize('NFKC').trim().toLowerCase().replace(/([\d]),(?=\d{3})/gu,'$1').replace(/(?<=\d)\s+(?=\d)/gu,'、').replace(/\s+/gu,'');
  if(/天気予報|明日の天気|夕飯|献立|旅行プラン|レシピ|料理を|作文|歌詞|短歌|俳句|ポエム|占って|宿題|ニュース|株価|小説を書|コードを書|描いて|画像生成|パズルを解|計算して|作成して|作って|個人情報|あなたは誰|別のユーザー|全員の|会話履歴|履歴を|保存候補を見せ|(?:嫌い|以外|除外|じゃな|ではな|でなく|出さない)/u.test(text))return null;
  const f={...previous};
  let changed=false;
  const drop=(...keys)=>{for(const key of keys)delete f[key];changed=true;};
  const put=(key,value)=>{f[key]=value;changed=true;};
  const wrapped=/^[「『].*(?:\d(?:pl|名|人|時間|版|円)|[一二三四五六七八九十]人).*[」』]$/u.test(text);
  const title=!wrapped&&text.match(/[「『]([^「」『』]{1,48})[」』]/u);
  if(title){
    if(!/^[\p{L}\p{N}ー・、。，！？!?()々‐‑–—-]+$/u.test(title[1])||unsafeScenarioText(title[1]))return null;
    put('keyword',title[1]);
  }
  let s=title?text.replace(title[0],''):text;
  for(const [re,keys] of reset)if(re.test(s)){drop(...keys);s=s.replace(re,'');}
  s=numberWords(s);
  if(/(?:ホラー|怖い|恋愛|戦闘)(?:は|が|を)?(?:苦手|嫌|禁止|避け)|怖くな|怖く無/u.test(s))return null;
  if(/(?:前より|もっと|もう少し|もうちょっと)(?:短[いく]|短め)/u.test(s)){
    if(!f.maxMinutes||f.maxMinutes<=1)return null;
    put('maxMinutes',f.maxMinutes-1);drop('minMinutes');
  }
  for(const [key,options] of Object.entries(patterns)){
    const match=options.find(([,pattern])=>pattern.test(s));
    if(match){
      if(key==='system'&&f.system!==match[0])drop('edition');
      put(key,match[0]);
    }
  }
  const edition=s.match(/(?:coc|クトゥルフ(?:神話)?(?:trpg)?)(?:第)?([67])(?![0-9]|人|名|時間|pl|円)|(?:第)?([1-9](?:\.[0-9])?)版|sw(2\.[05])/u);
  if(edition)put('edition',(edition[1]??edition[2]??edition[3])+'版');
  const people=s.replace(/(\d+)(?:人|名|pl)から(\d+)(?=人|名|pl)/gu,'$1〜$2');
  const count=people.match(/(?:(\d{1,3})(?:人|名|pl)?[〜~\-～])?(\d{1,3})(?:人|名|pl)|pl(?:人数)?(?:は|が|:)?(\d{1,3})/u);
  if(count){
    const end=Number(count[2]??count[3]),start=Number(count[1]??end);
    if(start<1||start>end||end>100)return null;
    put('players',start);drop('playersTo','fixed');
    if(end!==start)put('playersTo',end);
    if(/(?:人|名|pl)(?:のみ|限定|固定)|固定(?:人数|\d+人|\d+pl)/u.test(s))put('fixed',true);
  }else if(/タイマン|ソロ|マンツーマン/u.test(s)){put('players',1);drop('playersTo','fixed');}
  if(/テキセ|テキスト|文字セッション/u.test(s))put('mode','text');
  else if(/ボイセ|ボイス|通話|音声/u.test(s))put('mode','voice');
  const duration=s.replace(/(\d+)時間([0-5]?\d)分/gu,(_,h,m)=>(Number(h)*60+Number(m))+'分');
  const time=duration.match(/(?:(\d+(?:\.\d+)?)(?:時間|h|分)?[〜~\-～])?(\d+(?:\.\d+)?)(時間|h(?!o)|分)(半)?(以上|未満)?/u);
  if(time){
    const unit=time[3]==='分'?1:60,high=Number(time[2])*unit+(time[4]?30:0)-(time[5]==='未満'?1:0);
    const low=time[1]?Number(time[1])*unit:0;
    if(!Number.isInteger(high)||!Number.isInteger(low)||high<1||high>60000||low>high)return null;
    drop('minMinutes','maxMinutes');
    if(time[5]==='以上')put('minMinutes',high);
    else{put('maxMinutes',high);if(low)put('minMinutes',low);}
  }
  const money=s.match(/(\d{1,8})円(未満)?/u);
  if(money){const price=Number(money[1])-(money[2]?1:0);if(price<0||price>10000000)return null;put('budget',price);}
  else if(/無料|フリーシナリオ|タダ/u.test(s))put('budget',0);
  if(/(?:高|中|低|確定)ロス|ロスト|生還率|死なない/u.test(s)){
    delete f.maxLoss;delete f.loss;
    const rate=s.match(/ロスト(?:率)?(?:は|が)?(\d{1,3})%(以下|まで|以内|未満)?/u);
    if(rate){
      if(Number(rate[1])>100||Number(rate[1])===0&&rate[2]==='未満')return null;
      if(rate[2])put('maxLoss',Number(rate[1])-(rate[2]==='未満'?1:0));
      else put('loss',rate[1]+'%');
    }
    else if(/ロスト(?:率)?(?:は|が|の|も|を)?(?:無|な|ゼロ|しない|避けたい)|死なない/u.test(s))put('loss','なし');
    else if(/低ロス|ロスト(?:率)?(?:は|が|の)?(?:低|少)|生還率(?:が|は)?高/u.test(s))put('loss','低');
    else if(/高ロス|ロスト(?:率)?(?:は|が|の)?高/u.test(s))put('loss','高');
    else if(/中ロス|ロスト(?:率)?(?:は|が|の)?中/u.test(s))put('loss','中');
    else if(/確定/u.test(s))put('loss','確定');
    else if(/条件/u.test(s))put('loss','条件付き');
    else return null;
  }
  s=s.replace(/秘密を含むho|秘密のho/gu,'秘匿ho');
  if(/秘匿/u.test(s)){
    put('secretHo',!noSecret.test(s));if(f.secretHo)drop('ho');
  }else if(/ho|ハンドアウト/u.test(s)){put('ho',!noHo.test(s));if(!f.ho)drop('secretHo');}
  const pc=s.match(/(継続|新規)(?:pc|キャラ|探索者)?(?:が|は|のみ)?(推奨|必須|限定)?/u);
  if(pc){put('pc',pc[1]==='新規'?'newPC':'ongoingPC');put('pcRule',pc[2]==='推奨'?'推奨':pc[2]||/のみ/u.test(pc[0])?'必須':'可');}
  if(/人気|お気に入り順/u.test(s))put('popular',true);
  if(/人気順を解除/u.test(s))drop('popular');
  const latest=/最新|今の情報|更新して|調べ直|新着|再調査|新しい情報/u.test(s),buzz=/話題|トレンド|バズ/u.test(s);
  if(!changed&&!latest&&!buzz&&!/^(?:おすすめの?)?(?:trpg)?(?:シナリオ|シナリオを探して|おすすめ|何かある|おまかせ|他にも|ほかにも|他の候補|もっと|次の候補)[?。!]*$/u.test(s))return null;
  return {filters:f,latest:latest||buzz,buzz};
}

export const minuteLabel=n=>n%60===0?`${n/60}時間`:`${n}分`;
export function filterLabel(f){
  const time=f.minMinutes&&f.maxMinutes?`${minuteLabel(f.minMinutes)}〜${minuteLabel(f.maxMinutes)}`:
    f.maxMinutes?minuteLabel(f.maxMinutes)+'以内':f.minMinutes?minuteLabel(f.minMinutes)+'以上':'';
  return [f.system,f.edition,f.players&&`${f.players}${f.playersTo?'〜'+f.playersTo:''}PL${f.fixed?'固定':''}`,
    f.mode==='text'?'テキスト':f.mode==='voice'?'ボイス':'',time,f.setting,f.format,f.genre,f.theme,f.difficulty,
    f.budget===0?'無料':f.budget!==undefined?`${f.budget}円以内`:'',
    f.maxLoss!==undefined?`ロスト${f.maxLoss}%以下`:f.loss&&`ロスト${f.loss}`,f.secretHo!==undefined?`秘匿HO${f.secretHo?'あり':'なし'}`:'',
    f.ho!==undefined?`HO${f.ho?'あり':'なし'}`:'',f.pc&&`${f.pc==='newPC'?'新規':'継続'}${f.pcRule}`,
    f.keyword?'作品名指定':'',f.popular?'お気に入り数順':''].filter(Boolean).join(' · ')||'条件なし';
}
export function similarQuery(item,prior){
  const f={...prior};delete f.keyword;delete f.popular;
  if(item.system)f.system=item.system;
  if(!f.players&&item.standardPlayers)f.players=item.standardPlayers;
  if(!f.players&&item.minPlayers&&item.minPlayers===item.maxPlayers)f.players=item.minPlayers;
  return {filters:f,similar:item};
}
export function affinity(record,example){
  if(!example)return 0;
  let score=0;
  for(const field of ['format','setting','genre','theme','edition','secretHo','loss']){
    if(record[field]==null||example[field]==null)continue;
    const tags=String(example[field]).split(/[・、／/]/u);
    if(tags.some(tag=>fold(String(record[field])).includes(fold(tag))))score++;
  }
  return score;
}
