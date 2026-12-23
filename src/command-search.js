import {PermissionFlagsBits as P} from 'discord.js';
import {adminDestinations} from './admin-navigation.js';
import {menuDestinations} from './menu-catalog.js';

// Autocomplete runs on every keystroke. Only search this static catalogue.
// No member lookups, message content, stored shortcuts, history or AI calls.
const aliases={
  vc:'入室 通話 ロビー 参加 移動 空室 ボイス ボイチャ はいる にゅうしつ voice',
  read:'よみあげ 読み上げ 読上 ずんだもん 音声 一時停止 再開 チャット tts voicevox',
  game:'げーむ 遊ぶ あそぶ 続き じゃんけん 4目並べ 四目並べ ブラックジャック bj スロット カジノ バカラ',
  calendar:'よてい カレンダー すけじゅーる スケジュール 日付 共有 投稿 予定の共有 予定表の共有 今日 きょう 今週 明日 週末 予定表 ちょっきん 検索 ics',
  stop:'終了 止める とめる ていし 読上停止 よみあげをとめる',
  profile:'なまえ 名前 よみかた よみがな 呼び名 自分 ふりがな ニックネーム',
  wallet:'ちっぷ 財布 履歴 残高 譲渡 渡す 送る ざんだか',
  scenario:'しなりお シナリオ検索 対話 シナリオ相談 作品探し TRPG 探す 作品 比較 保存候補 おすすめ クトゥルフ coc 秘匿HO',
  'open-scenarios':'シナリオ検索 使用量 予算 上限 残額 調査 openai terra luna',
  workshop:'画像工房 がぞう こうぼう 画像加工 変換 サイズ 絵文字 スタンプ 切り抜き 圧縮 png jpeg',
  dice:'ダイス さいころ だいす サイゼロール ロール 1d100 振る ふる 式 ルール',
  'open-schedule':'カレンダー よてい 予定表 スケジュール 共有投稿 共有する 予定の共有 予定表を共有 予定を追加 予定の追加 予定表の共有 追加 編集 色 取り込み ics',
  'open-trpg':'卓 たく キャラクター シート PC パネル いあきゃら 控え バックアップ zip',
  'open-densuke':'でんすけ にってい 日程調整 アンケート 伝助 回答 候補日 メール',
  'nav-vc':'ぶいしー ボイス ボイチャ 入室先 ロビー 直接入室 待機秒数',
  'nav-audio':'ずんだもん 読み上げ よみあげ よみかた 読み方 辞書 単語 おんせい 音量 参加告知 voicevox',
  'nav-panel':'ロビー VC パネル 設置 はいる',
  'open-banner':'プロフィール ばなー ヘッダー 画像 アップロード',
  'open-forum':'タグ たぐ フォーラム 整理 順番',
  'open-updates':'アップデート ばーじょん こうしん 更新 確認 容量 空き バージョンアップ version update',
  diagnose:'しんだん 状態 けんげん 権限 音声 読み上げ ずんだもん 速度 測定 応答時間 レスポンス 遅い 10062 スペック CPU メモリ じぇぶ じぇヴ jev AI ダイス お試し テスト beatapi',
  'open-security':'脆弱性 ぜいじゃくせい セキュリティ 依存 勧告 osv cve 診断',
  'open-servers':'サーバー れんけい 連携 サブ コピー サーバーコピー 複製 スレッド 同期 どうき 保留 添付',
  'open-chips':'ちっぷ 調整 残高 付与 枚数 履歴 財布',
  'nav-overview':'現在 一覧 確認 設定 せってい だいす ダイス ロール 返信 dice on off',
  'open-runtime':'環境変数 かんきょう きどう 有効化 読み上げ よみあげ スレッド数 合成 tts env',
  'open-restart':'さいきどう リスタート 再起動 再接続 反映 restart reboot',
};
const normalize=value=>value.normalize('NFKC').toLowerCase().replace(/[ァ-ヶ]/gu,c=>String.fromCharCode(c.charCodeAt(0)-0x60));
const tokens=value=>normalize(value).split(/[^\p{L}\p{N}ー]+/u).filter(Boolean);
const entry=(value,name,label=name,description='')=>({
  value,name,label:normalize(label),words:tokens([label,value,aliases[value],name,description].join(' ')),
});
const names={read:'読み上げを開く',game:'ゲームを開く',calendar:'このチャンネルの予定表',stop:'読み上げを停止',dice:'チャットダイスの使い方'};
const catalog={
  menu:['vc','read','game','calendar','stop','profile','wallet','workshop','scenario','dice'].map(value=>entry(value,names[value]??menuDestinations[value].label,menuDestinations[value]?.label,menuDestinations[value]?.summary)),
  admin:adminDestinations.map(d=>entry(d.action,`${d.categoryLabel} / ${d.label}`,d.label,d.description)),
};
export const commandAction=(command,value)=>Object.hasOwn(catalog,command)&&catalog[command].some(item=>item.value===value);
export function commandChoices(command,query=''){
  if(!Object.hasOwn(catalog,command)||typeof query!=='string'||query.length>100)return [];
  const terms=tokens(query);
  if(query.trim()&&!terms.length)return [];
  const score=(item,term)=>{
    if(item.label===term)return 10;
    if(item.label.startsWith(term))return 8;
    if(item.words.includes(term))return 6;
    if(item.label.includes(term))return 4;
    return item.words.some(word=>word.includes(term))?1:0;
  };
  return catalog[command].flatMap(item=>{
    const matches=terms.map(term=>score(item,term));
    return matches.includes(0)?[]:[{item,rank:matches.reduce((sum,n)=>sum+n,0)}];
  }).sort((a,b)=>b.rank-a.rank).slice(0,25).map(({item:{name,value}})=>({name,value}));
}
export async function suggestCommand(i){
  const allowed=i.commandName==='menu'||i.commandName==='admin'&&i.memberPermissions?.has(P.Administrator)===true;
  const field=allowed?i.options.getFocused(true):null;
  const result=field?.name==='操作'&&typeof field.value==='string'?commandChoices(i.commandName,field.value):[];
  try{await i.respond(result);}catch{/* Expired suggestions must never trigger a command or be sent again. */}
}
