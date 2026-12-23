// Offline examples with invented works. Uses Discord builders and never opens a database.
import {searchScreen,scenarioUsage,threadWelcome,threadCard} from '../src/scenario-cards.js';
import {defaults,dollar} from '../src/scenario-budget.js';
import {previewPanels} from './preview-panels.js';

const now=Date.parse('2026-12-23T12:00:00+09:00');
const first={title:'夜風が届く駅',author:'木の葉',circle:'架空図書室',system:'CoC',edition:'6版',minPlayers:2,maxPlayers:2,
  voiceMin:120,voiceMax:180,textMin:null,textMax:null,otherMin:null,otherMax:null,format:'シティ',setting:'現代日本',
  genre:'ミステリー',theme:'音楽・謎解き',required:null,recommended:'聞き耳・図書館',optional:'芸術（音楽）',difficulty:null,
  price:500,currency:'JPY',loss:'条件付き',lossCondition:'選択次第',ho:true,secretHo:true,newPC:'推奨',ongoingPC:'可',
  summary:'深夜の駅で手渡された切符には、明日の日付と知らない街の名前が記されていた。',
  saleUrl:'https://booth.pm/ja/items/1',sourceUrl:'https://booth.pm/ja/items/1',favorites:null,spll:null,checkedAt:now-1000};
const next={...first,title:'飛行船と雨の日の地図',price:0,secretHo:false,loss:'低',lossCondition:null,voiceMax:240,setting:'近未来',format:'クローズド'};
const result={source:'DB＋Web',filters:{players:2,system:'CoC',maxMinutes:240},rows:[first,next],note:''};
const screen={key:'example',tab:'results',view:'summary',result,index:0,saved:[],online:true};
const stats={limits:defaults,online:true,active:0,from:now-86400000,until:now+20*86400000,cap:90*dollar,
  remaining:89.5*dollar,cost:.5*dollar,held:0,web:4,ranks:2,notices:1,requests:7,searches:11,unknown:0,input:9500,
  cache:1000,writes:0,output:5900,reasoning:800,guildWeb:2,userWeb:1,minute:1};
const state={asking:'budget',current:{...result,index:0,taste:{like:['推理'],avoid:['ホラー']}}};
const interrupted={source:'DB',filters:{players:10},rows:[],interrupted:'web',retryAt:now+300000,advisory:'',taste:{like:[],avoid:[]}};
const scenes=[
  ['条件を入力','同じ場所では自分の前の条件から続けられます。',searchScreen({...screen,tab:'home'},now)],
  ['作品の紹介','確認できた情報だけを表示。操作は本人専用です。',searchScreen(screen,now)],
  ['詳しい情報','探索者の条件、技能、出典を確認できます。',searchScreen({...screen,view:'detail'},now)],
  ['比較','候補を2〜3件選ぶと、同じ項目で比較できます。',searchScreen({...screen,view:'compare',compare:[0,1]},now)],
  ['見つからなかったとき','希望条件を変更して検索を続けられます。',searchScreen({...screen,result:{...result,rows:[]}},now)],
  ['使用量','管理者は予算と調査枠を確認できます。',scenarioUsage(stats)],
  ['非公開スレッド','受付を開始したときの案内です。',threadWelcome(false,false)],
  ['会話で候補を選ぶ','「推理が好き。ホラーは苦手」への返答例です。',threadCard({kind:'results',state},'sample',now)],
  ['この中でどっちが安い？','「1と2を比べて」と送ると、出典と一緒に表示します。',threadCard({kind:'compare',state,rows:result.rows},'sample',now)],
  ['調査が中断したとき','登録済みの作品に一致がない場合も、10人の条件を保持します。',
    {embeds:[],...threadCard({kind:'results',state:{current:interrupted}},'sample',now)}],
  ['フォームから再検索','時刻を過ぎてから、条件を入れ直さずに再検索できます。',
    searchScreen({...screen,result:interrupted},now)],
  ['直近の失敗','管理者向けの表示例です。外部サービスのエラー本文は保存しません。',
    scenarioUsage({...stats,blockedUntil:now+300000,lastFailure:{kind:'web',code:'source',at:now,elapsed:25000}})],
];
process.stdout.write(previewPanels('v8.10.1　シナリオ検索',scenes));
