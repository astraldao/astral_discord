import {diagnosticsScreen} from '../src/diagnostics.js';
import {jevDiagnosticsScreen} from '../src/jev-diagnostics.js';
import {previewPanels} from './preview-panels.js';

const config={configured:true,model:'jev-1.14',last:'allow',lastModel:'jev-1.14',lastScore:.84,threshold:.75,cacheHits:4,joined:2,
  tally:{bands:[4,2,3,2,1],failed:0},usage:{chat:12,probes:1,busy:0,paused:0,source:'chat',lastChatMs:145}};
const activity={local:21,guide:2,candidates:9,assisted:5,throttled:0,changed:1,unknown:0};
const dice={enabled:true,fullContent:true,judge:config,activity};
const base={id:'example',view:'diagnostics',diagnosticTab:'dice',page:0,jevToken:'example',jevConfig:config,
  diagnostics:{checkedAt:1793000000000,version:'8.8.0',voice:{},channels:[],dice}};
const scenes=[
  ['ダイスとJevの利用状況','このサーバーでの最近の反応と、Bot全体の送信回数を区別できます。',diagnosticsScreen(base)],
  ['文章を確認','投稿例は外部へ送らず、Bot内の振り分けだけを確認します。',jevDiagnosticsScreen({...base,jevPreview:'local'})],
  ['Jevの判定対象','曖昧な文章を入力したときも、確認画面では料金が発生しません。',jevDiagnosticsScreen({...base,jevPreview:'judge'})],
  ['接続試験','管理者が「有料で試す」を選んだときの結果例です。',jevDiagnosticsScreen({...base,jevResult:{model:'jev-1.14',status:'allow',score:.85,elapsedMs:145,attempts:['jev-1.14']}})],
];
process.stdout.write(previewPanels('v8.8　ダイスとJev',scenes));
