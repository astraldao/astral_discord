import {versionScreen} from '../src/version-ui.js';
import {restartScreen} from '../src/restart-ui.js';
import {previewPanels} from './preview-panels.js';

const current={sha:'a'.repeat(40),version:'8.0.0'},latest={sha:'b'.repeat(40),version:'8.6.0'};
const data={supported:true,current,latest,checkedAt:1793000000000,phase:'idle'};
const MiB=1024*1024;
const capacity={currentSha:current.sha,targetSha:latest.sha,archiveBytes:2.5*MiB,sourceBytes:8*MiB,dataBackupBytes:600*1024,freeBytes:881*MiB,dependencies:'reuse'};
const base={id:'example',turn:2,data,capacity};
const store={snapshot:()=>({running:{ASTRAL_BACKUP_TTS:'0',VOICEVOX_BACKUP_THREADS:'1'},effective:{ASTRAL_BACKUP_TTS:'1',VOICEVOX_BACKUP_THREADS:'2'},pending:true})};
const scenes=[
  ['確認した版','対象のコミットと稼働版からの変更一覧を開けます。',versionScreen(base)],
  ['保存容量','OSの空きと追加で使う領域を分けて確認できます。',versionScreen({...base,capacity:{...capacity,freeBytes:153*MiB},versionView:'capacity'})],
  ['更新の最終確認','対象の版と実行期限を確認して、管理者が実行します。',versionScreen({...base,confirm:true})],
  ['更新中','状況を読み直しても更新処理は重複しません。',versionScreen({...base,data:{...data,phase:'preparing'}})],
  ['再起動を待つ理由','読み上げを開始したサーバーで停止できます。',restartScreen(base,store,'reading')],
  ['設定を反映する','変更内容を最後に確認します。',restartScreen({...base,confirm:true},store)],
];
process.stdout.write(previewPanels('v8.6　更新と再起動',scenes));
