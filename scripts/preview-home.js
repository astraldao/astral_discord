import {mainMenuScreen} from '../src/main-menu.js';
import {adminScreen} from '../src/admin.js';
import {shortcutScreen} from '../src/shortcut-ui.js';
import {diagnosticsScreen} from '../src/diagnostics.js';
import {commandChoices} from '../src/command-search.js';
import {previewPanels} from './preview-panels.js';
const config={lobbyId:'111111111111111111',targetIds:['A','B','C'],seconds:5,voice:true,volume:30,words:[]};
const s={id:'demo',view:'home'},reading={readingEnabled:true,readingOwned:true,readingWaiting:2};
const times=(median,p95)=>({count:41,median,p95});
const timing={count:42,failed:1,expired:1,duplicate:0,age:times(94,280),before:times(2,68),ack:times(115,238),display:times(423,1174),
  groups:[{feature:'schedule',count:9,median:530,p95:1490},{feature:'voice',count:10,median:262,p95:590}]};
const scenes=[
  ['メニュー','必要な操作を先頭に。最近使った機能は同じ選択欄の上に出ます。',mainMenuScreen({admin:true,capabilities:reading,recent:['game','calendar'],pins:['calendar','workshop','read']})],
  ['ボタン配置','欄ごとに機能を選択し、並びを見てから保存します。',shortcutScreen('menu',{...s,turn:2,draft:['calendar','workshop','read'],standard:['vc','calendar','read'],original:[]})],
  ['管理メニュー','運用中の状態を確認して、よく使う設定へ進めます。',adminScreen(s,config,undefined,'',{pins:['open-servers','open-schedule','diagnose'],status:{version:'8.0.0',speech:true,waiting:2,entries:0}})],
  ['操作の検索','/admin の「操作」に「同期」と入力し、候補を選ばずに送信した例です。',adminScreen(s,config,undefined,'**操作の候補**　一覧から選んでください。',{pins:[],matches:commandChoices('admin','同期').map(c=>c.value)})],
  ['動作診断','過去15分の応答時間と失敗をまとめて確認できます。',diagnosticsScreen({...s,view:'diagnostics',diagnosticTab:'response',diagnostics:{version:'8.0.0',voice:{},channels:[],timing}})],
];
process.stdout.write(previewPanels('v8.0　自分のメニューと応答時間',scenes));
