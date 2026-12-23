import {parseScenarioQuery,similarQuery,filterLabel} from './scenario-query.js';
import {safePhrase,mergeTastes,tasteLabel} from './scenario-intent.js';

// Only two result lists, selected numbers and structured preferences survive a turn.
const ask=question=>({action:'ask',question});
const decline={action:'decline'};
const help={action:'help'};
const serials='零一二三四五六七八九十';
const ordinals=s=>s.replace(/[一二三四五六七八九十](?=番|つ目|作目|と[一二三四五六七八九十])/gu,n=>serials.indexOf(n));
const soft=[
  ['感動',/エモ|泣け|泣き|感動|余韻|切な|しっとり/u],
  ['人間関係',/関係性?|友情|絆|バディ|親友|二人の仲|うちよそ/u],
  ['RP重視',/rp|ロールプレイ|対話|会話中心/u],
  ['優しい',/ほのぼの|優しい|やさしい|癒やし|癒し|あったか|温か/u],
  ['明るい',/明る|楽しい|笑え|ギャグ|コメディ/u],
  ['ホラー',/ホラー|恐怖|怖い|怖か|こわい|怖すぎ|こわすぎ|怖[くさ]/u],
  ['重い',/重い|重か|重すぎ|鬱|胸糞|陰惨|救いがない/u],
  ['戦闘',/戦闘|バトル|アクション/u],['恋愛',/恋愛|ロマンス/u],
  ['探索',/探索重視|探検|調査中心/u],['推理',/謎解き|推理|ミステリ/u],
  ['初心者向け',/初めて(?:でも|遊ぶ|の卓|のtrpg)|初心者|入門/u],['短時間',/短め|短い|サクッ|さくっ|短時間|長すぎ/u],
  ['低予算',/安め|安い|リーズナブル|高すぎ/u],['低ロスト',/生還したい|死にたくない|ロストしたくない/u],
];
const negative=/苦手|嫌い|避け|無理|いやだ|嫌だ|少なめ|以外|抜き|なし|無し|怖くな|しんどい|重すぎ|怖すぎ|こわすぎ|多すぎ|いらない|好みじゃな|好きじゃな|合わな/u;
function preferences(s){
  const like=[],avoid=[];
  const text=s.split(/(?:[、,。！!]|けど|けれど|ので|よりも|代わりに|だから|それと)/u).map(part=>{
    const hits=soft.filter(([,re])=>re.test(part));
    if(!hits.length)return part;
    const bad=negative.test(part);
    if(!bad&&!/もっと|好き|がいい|したい|重視|雰囲気|感じ|っぽ|系|気分|[てが]ほしい|ほしいな|すぎ/u.test(part)&&parseScenarioQuery(part))return part;
    for(const [tag,re] of hits){
      (bad?avoid:like).push(tag);
      part=part.replace(re,'');
    }
    return part.replace(negative,'');
  }).join('、');
  return {text,like,avoid};
}
function reference(s){
  const normalized=ordinals(s);
  const numbers=Array.from(normalized.matchAll(/(?:第)?(\d{1,3})(?=番|つ目|作目|件目|[と、,]|を?(?:比較|比べ|保存|詳し|見せ)|[でのが]?(?:詳細|違い)|$)/gu),m=>Number(m[1]));
  return {numbers,previous:/さっき|前回|ひとつ前|前の(?:候補|検索|一覧|結果)/u.test(s)};
}
const isComparison=/比べ|比較|違い|どっち|どれが|どちら(?!でも)/u;
const facets=[
  ['time',/時間|長さ|何分|どれくらいかか|テキセ|ボイセ/u],['price',/価格|値段|いくら|無料|有料/u],
  ['loss',/ロスト|生還率/u],['handouts',/秘匿|ho|ハンドアウト/u],['players',/人数|何人|何名|何pl/u],
  ['skills',/技能|スキル/u],['pc',/探索者|新規|継続/u],['setting',/舞台|どこ/u],
  ['story',/あらすじ|概要|どんな(?:話|内容|物語|作品|シナリオ)/u],
];
const facetOf=s=>facets.find(([,pattern])=>pattern.test(s))?.[0];
function contextual(s,state){
  const {asking='players'}=state;
  if(/^\d{1,7}$/u.test(s)){
    if(asking==='players')return s+'人';
    if(asking==='time')return s+'時間';
    if(asking==='budget')return s+'円';
  }
  if(asking==='secret'&&/^(?:あり|なし|有り|無し)(?:で)?$/u.test(s))return '秘匿HO'+s;
  if(/^(?:どちらでも|どっちでも|おまかせ|なんでも|未定|不問|こだわらない|指定なし)$/u.test(s)){
    return ({time:'時間は不問',budget:'予算は不問',secret:'秘匿HOは不問',players:'人数は不問',system:'システムは不問'})[asking]??'おまかせ';
  }
  return s;
}
export function planTurn(value,state,online){
  if(!safePhrase(value))return decline;
  let s=value.normalize('NFKC').toLowerCase().replace(/(?<=\d)\s+(?=\d)/gu,'、').replace(/\s+/gu,'').replace(/[。!?★〜]+$/gu,'');
  const current=state.current,ref=reference(s);
  if(/^(?:dbのみ|dbだけ|データベースのみ)(?:で|で探して|にして)?$/u.test(s))return {action:'retry',dbOnly:true};
  if(/^(?:同じ条件で)?(?:もう一度|もう一回|もういちど|再検索|再試行|リトライ|やり直して|調べ直して)(?:検索|探して|調べて|して|お願い)?$|^同じ条件で$/u.test(s))return {action:'retry'};
  if(/^(?:終了|おしまい|終わり|相談終了|ストップ|終わる|終了して|もう大丈夫)$/u.test(s))return {action:'end'};
  if(/^(?:最初から|リセット|やり直し|条件をリセット|仕切り直し|別の相談)$/u.test(s))return {action:'reset'};
  if(/^(?:戻る|前に戻る|もどる|前の(?:候補|検索|条件)に戻(?:る|して)|さっきの一覧|ひとつ前に戻して)$/u.test(s))return {action:'back'};
  if(/^(?:こんにちは|こんばんは|よろしく|相談したい|シナリオを探して|何かおすすめ|おすすめある|何か探したい|何から決める)(?:です|お願いします)?$/u.test(s))return ask(!current?.filters.players?'players':'mood');
  if(/^(?:ヘルプ|使い方|何ができる|ありがとう|どうも|助かった)/u.test(s))return help;
  if(/(?:保存済み|保存一覧|保存候補|ブックマーク一覧|保存した(?:シナリオ|作品|候補)|お気に入りを見)/u.test(s))return {action:'shelf'};
  if(/^(?:(?:これ|それ|この作品|このシナリオ|選択中|(?:第)?\d+番(?:目)?)(?:を|の|も)?)?(?:候補に)?(?:保存|保存を?解除|候補から外す|ブックマーク)(?:して|する|お願い|しといて|したい)?$/u.test(ordinals(s))){
    return {action:/解除|外す/u.test(s)?'remove':'save',...ref};
  }
  if(/保存|ブックマーク|消して/u.test(s))return help;
  if(isComparison.test(s)&&!/^どっちでも/u.test(s))return {action:'compare',...ref};
  if(/似た|似てる|似てい|類似|こんな感じ|同じような/u.test(s))return {action:'similar',...ref};
  if(/^(?:次|つぎ|次の作品|次を見せて|次のページ|次は|前へ|前の作品|前のページ)$/u.test(s))return {action:'step',delta:s.startsWith('前')?-1:1};
  if(/^(?:どれ|おすすめ|お勧め|推し|一番おすすめ|いちばん|この中でおすすめ)(?:がいい|は|を教えて|を選んで|して|を教えてほしい)?$/u.test(s))return current?.rows.length?{action:'recommend'}:current?{action:'list'}:ask('players');
  if(/^(?:一覧|候補|検索結果|条件|今の条件|候補一覧|今までの候補)(?:を見せて|を教えて|は|に戻る)?$/u.test(s))return {action:'list'};
  const facet=facetOf(s);
  if(current?.rows.length&&facet&&(/(?:は|なの|かな|ある|ありそう|るの|できる|いける|教えて|知りたい|大丈夫|高い|低い|かかる)$/u.test(s)||/どんな|何人|何分|何時間|何pl|いくら|あらすじ/u.test(s)||
    /^(?:それ|これ|この作品|さっきの|選んだ)/u.test(s)&&/[?？]/u.test(value)))return {action:'details',...ref,facet};
  if(/詳し|詳細|もう少し教えて|どんな(?:話|内容|作品|シナリオ)|どんな感じ|いくら|推奨技能|必須技能|所要時間|作者は|ロスト(?:率)?は$|秘匿(?:ho)?は$|(?:条件|時間|値段|価格|舞台|難易度)は$|何時間|何人用|技能は/u.test(s)||
    ref.numbers.length&&/番|作目|つ目/u.test(s))return {action:'details',...ref,facet};
  if(/^(?:(?:ほか|他|別)(?:に|にも|の|が|も)?(?:もっと)?(?:候補|作品|シナリオ|やつ)?(?:は|ある|見せて|お願い|を探して|を見たい|がいい|のがいい|も見たい|も見せて)?|次の候補|ほかにもっと遊べるやつある)$/u.test(s))return {action:'other'};
  if(current?.rows.length&&/^(?:これは|これ|それ|これはちょっと|この作品は)?(?:違う|ピンとこない|微妙|いまいち|好みじゃない|合わない|別のがいい|パス)$/u.test(s))return {action:'skip'};
  if(current?.rows.length&&/^\d{1,2}$/u.test(s)&&!['time','budget','players'].includes(state.asking))return {action:'details',numbers:[Number(s)]};
  s=contextual(s,state);
  const clear=/^(?:やっぱり)?(?:条件を変えて|最初から|リセットして|新しく探して)/u.test(s);
  const before=clear?{}:current?.filters??{};
  const {like,avoid,text}=preferences(s);
  const skipSlot=/^(?:どちらでも|どっちでも|おまかせ|なんでも|未定|不問|こだわらない|指定なし)[。!！?？]*$/u.test(value.trim())?state.asking:null;
  const parsed=parseScenarioQuery(text,before);
  if(current?.rows.length&&!negative.test(s)){
    const r=current.rows[current.index];
    const minutes=r.voiceMax??r.otherMax??r.textMax;
    if(/(?:もっと|より|少し)(?:短い|短く|短め)/u.test(s)&&minutes>1){
      const target=Math.min(minutes-1,(before.maxMinutes??Infinity)-1);
      if(target>0)return {action:'search',parsed:parseScenarioQuery(target+'分以内',before)};
    }
    if(/(?:もっと|より|少し)(?:安い|安く|安め)/u.test(s)&&r.currency==='JPY'&&r.price>0){
      return {action:'search',parsed:parseScenarioQuery((r.price-1)+'円以内',before)};
    }
  }
  const preferencesOnly=like.length||avoid.length;
  const reject=!!current?.rows.length&&/これはちょっと|すぎ|合わな|好きじゃな|期待と違|(?:これ|この作品|今の)(?:が|は|のは).*苦手/u.test(s);
  // Do not invite the model to answer unrelated conversation. Only nuanced
  // preferences in an explicit search can use the paid, tool-free classifier.
  const contextualRequest=/シナリオ|trpg|卓|遊びた|遊べ|物語|作品|探索者|読後感|雰囲気|セッション|気分|好き|苦手|刺さ|余韻|系が|がいい|なやつ|切ない|感じ|したい|よりも|すぎ|合わな/u.test(s);
  if(online&&contextualRequest&&(!parsed||preferencesOnly)&&!/[「」『』]/u.test(s)){
    return {action:'interpret',phrase:value,parsed,clear,reject,like,avoid};
  }
  if(!parsed&&!preferencesOnly)return contextualRequest?ask('mood'):decline;
  return {action:'search',parsed,clear,reject,like,avoid,skipSlot};
}
export function interpretTurn(plan,state,answer){
  if(answer.action!=='search')return answer;
  if(!answer.filters.length&&!answer.like.length&&!answer.avoid.length&&!plan.parsed)return ask('mood');
  // Numeric constraints come from the local parser, never from a model guess.
  const previous=plan.clear?{}:state.current?.filters??{};
  const parsed=answer.filters.length?parseScenarioQuery(answer.filters.join('、'),plan.parsed?.filters??previous):plan.parsed;
  return {...plan,action:'search',parsed,like:answer.like,avoid:answer.avoid};
}
export function modelContext(plan,state){
  const c=state.current;
  return {phrase:plan.phrase,asked:state.asking??null,count:c?.rows.length??0,
    conditions:filterLabel(c?.filters??{}),preferences:tasteLabel(c?.taste)};
}
export function dialogueQuery(plan,state){
  const current=plan.clear?null:state.current;
  const base=plan.previous?state.previous??current:current;
  const filters={...(plan.parsed?.filters??base?.filters??{})};
  const taste=mergeTastes(base?.taste,plan.like,plan.avoid);
  const excluded=new Set(base?.exclude??[]);
  const focus=base?.rows[base.index];
  let query={...plan.parsed,filters};
  if(plan.action==='retry'){
    if(!current)return null;
    query={filters,similar:current.example,latest:current.latest,buzz:current.buzz};
  }else if(plan.action==='similar'){
    if(plan.numbers?.length>1)return null;
    const example=plan.numbers?.length?base?.rows[plan.numbers[0]-1]:focus;
    if(!example)return null;
    query=similarQuery(example,filters);
    excluded.add(example.sourceUrl);
  }else if(plan.action==='other'||plan.action==='skip'||plan.reject){
    if(!current)return null;
    delete filters.keyword;
    for(const r of plan.action==='other'?current.rows:[focus])if(r)excluded.add(r.sourceUrl);
  }
  for(const tag of plan.avoid??[]){
    if(filters.genre===tag||tag==='推理'&&filters.genre==='ミステリー')delete filters.genre;
    if(filters.theme===tag||tag==='感動'&&filters.theme==='エモ')delete filters.theme;
  }
  return {...query,taste,exclude:[...excluded].slice(-30)};
}
export function nextQuestion(query,rows,skip,preferred){
  const f=query.filters;
  const missing={players:!f.players,system:!f.system,time:!f.maxMinutes&&!f.minMinutes,
    budget:f.budget===undefined,secret:f.secretHo===undefined&&f.ho!==false};
  if(preferred&&(preferred==='mood'||missing[preferred]))return preferred;
  // With no match, invite relaxing a constraint instead of collecting more.
  if(!rows.length&&(!missing.budget||!missing.time||!missing.secret||f.players&&f.system))return 'relax';
  return Object.keys(missing).find(slot=>missing[slot]&&skip!==slot)??'mood';
}
export function chooseTurn(plan,state){
  const c=state.current,base=plan.previous?state.previous??c:c;
  if(!base?.rows.length)return null;
  const numbers=plan.numbers??[];
  if(numbers.some(n=>!Number.isInteger(n)||n<1||n>base.rows.length)||numbers.length>3)return null;
  if(plan.action==='compare'){
    let picks=numbers.map(n=>base.rows[n-1]);
    if(picks.length===1)picks.unshift(c.rows[c.index]);
    if(!picks.length&&plan.previous&&state.previous)picks=[c.rows[c.index],base.rows[base.index]];
    if(!picks.length)picks=base.rows.slice(0,Math.min(3,base.rows.length));
    picks=picks.filter(Boolean);
    if(picks.length<2||new Set(picks.map(r=>r.sourceUrl)).size!==picks.length)return null;
    return {picks};
  }
  const index=plan.action==='recommend'?0:plan.action==='step'?base.index+plan.delta:numbers.length?numbers[0]-1:base.index;
  if(numbers.length>1||!base.rows[index])return null;
  return {selected:base.rows[index],index,base};
}
