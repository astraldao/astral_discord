import {runtimeEnvScreen} from '../src/runtime-env-ui.js';
import {previewPanels} from './preview-panels.js';

const base={ASTRAL_BACKUP_TTS:'0',VOICEVOX_BACKUP_THREADS:'2'},saved={ASTRAL_BACKUP_TTS:'1',VOICEVOX_BACKUP_THREADS:'4'};
function screen(values={},changes=null,undo=false,original={}){
  const running={...base,...original},effective={...base,...values};
  const state={running,effective,base,values,original,pending:Object.keys(base).some(key=>running[key]!==effective[key]),changed:Object.keys(base).some(key=>original[key]!==values[key])};
  return runtimeEnvScreen({id:'example',turn:2,limit:1,stage:changes?{changes,undo}:null},{snapshot:()=>state});
}
const scenes=[
  ['保存前の設定','変更したい値を直接選びます。トークンは扱いません。',screen()],
  ['変更をまとめて確認','CPUの割り当てによる実際の合成スレッド数の目安も表示します。',screen({},saved)],
  ['反映するタイミング','次回起動後の値と稼働中の値を比較します。',screen(saved)],
  ['起動時の設定に戻す','確認後に、今回の起動以降の変更を取り消します。',screen(saved,{ASTRAL_BACKUP_TTS:null,VOICEVOX_BACKUP_THREADS:null},true)],
  ['読み上げをOFFにする','本文を使う他の機能への影響を確認できます。',screen(saved,{ASTRAL_BACKUP_TTS:'0'},false,saved)],
  ['外部設定に戻す','ホストの設定や既定値に戻るときも、変更後の値を確認できます。',screen(saved,{VOICEVOX_BACKUP_THREADS:null},false,saved)],
];
process.stdout.write(previewPanels('v8.7　起動設定',scenes));
