import {backupReaderScreen} from '../src/backup-reader.js';
import {previewPanels} from './preview-panels.js';

const state={id:'dddddddddddd',ready:true,textId:'text',voiceId:'voice',queue:[],phase:'waiting',mode:'chat',controlRevision:12,
  metrics:{started:12,prefetched:4,reused:5,lastMs:1380,lastParts:{queuedMs:1275,accessMs:100,firstAudioMs:0,playerMs:5,prefetched:true,reused:true},
    freeStarts:[270,101,110,420,275,268,104,113],overBudget:5,dropped:0,lastGapMs:0}};
const smooth={...state,buffered:true,queue:[{}],phase:'processing',currentJob:{buffered:true}};
const demo=(s,details=false)=>{
  const message=backupReaderScreen(s,true,{details}),card=message.embeds[0];
  card.setDescription(card.data.description.replaceAll('<#text>','#雑談').replaceAll('<#voice>','🔊 談話室'));
  return message;
};
const scenes=[
  ['開始前','読みたいチャンネルで、先にVCに参加します。',demo(null)],
  ['すぐ再生','通常は冒頭の音ができしだい再生します。',demo(state)],
  ['処理状況・内訳','順番待ちを含む全体と、すぐに処理を始めた投稿を分けて確認します。',demo({...state,metrics:{...state.metrics,lastGapMs:320}},true)],
  ['なめらか再生','操作欄で選んだ後の新しい投稿から、一件ずつ全文の音声を準備します。',demo(smooth)],
  ['待機分の消去','今の文章は最後まで再生します。消去の対象は確認時の待機分だけです。',demo({...smooth,clearIntent:{ids:[4]}})],
];
process.stdout.write(previewPanels('v8.3　バックアップ読み上げ',scenes));
