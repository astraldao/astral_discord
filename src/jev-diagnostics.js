import {ActionRowBuilder,ButtonBuilder,ButtonStyle} from 'discord.js';
import {beatApiPaidModel,beatApiDiceSample,beatApiDiceThreshold,safeDiceJudgeState} from './beatapi-dice.js';
import {themed} from './ui.js';
const {payload}=themed('admin');
const failures={disabled:'APIキーが未設定です。ホスティング側のBEATAPI_API_KEYを設定し、プロセス全体を再起動してください。','configuration-error':'起動設定のモデル名を確認してください。有料モデル jev-1.14 に対応しています。','free-retired':'BeatAPIの無料Jevは提供を終了しました。無料限定の設定ではローカルのダイスだけを使います。','rate-limit':'APIの回数制限です。待機後にもう一度試してください。','no-credits':'有料版の残高が不足しています。BeatAPIの残高を確認してください。','http-error':'APIがエラーを返しました。キー・モデルの利用権限を確認してください。','invalid-response':'通信または応答の形式を確認できませんでした。接続先の稼働状況を確認してください。',timeout:'3秒以内に応答を確認できませんでした。自動再送はしません。',busy:'チャットの判定処理が混雑しています。少し待って試してください。',cooldown:'APIへの送信を待機中です。待機後にもう一度試してください。','test-cooldown':'接続試験は10秒に1回です。少し待って試してください。',cancelled:'権限または画面の状態が変わったため、送信を中止しました。'};
export function safeJevProbe(raw){
  if(!raw||typeof raw!=='object'||Array.isArray(raw))return null;
  const status=['allow','deny','uncertain'].includes(raw.status)||Object.hasOwn(failures,raw.status)?raw.status:'invalid-response';
  const finite=(n,max)=>Number.isFinite(n)&&n>=0&&n<=max;
  return {status,model:raw.model===beatApiPaidModel?raw.model:null,score:finite(raw.score,1)?raw.score:null,attempts:Array.isArray(raw.attempts)?raw.attempts.slice(0,1).filter(m=>m===beatApiPaidModel):[],elapsedMs:finite(raw.elapsedMs,3600000)?Math.round(raw.elapsedMs):null,checkedAt:finite(raw.checkedAt,8640000000000000)?Math.floor(raw.checkedAt):null,retryAfterSeconds:Number.isInteger(raw.retryAfterSeconds)&&finite(raw.retryAfterSeconds,600)?raw.retryAfterSeconds:0};
}
export function jevDiagnosticsScreen(s){
  const config=safeDiceJudgeState(s.jevConfig),r=safeJevProbe(s.jevResult),success=r&&['allow','deny','uncertain'].includes(r.status)&&r.model&&r.score!==null;
  const setup=config?.configured?`使用モデル **${config.model}（有料）**\n接続試験もBeatAPIの入力トークン料金がかかります。`:failures[config?.last]??failures.disabled;
  const instructions=config?.configured?'「Jevを試す」を押すと例文だけをBeatAPIに送ります。結果はこの画面に表示します。':'「1d10」や「1d10ふって」など明確な依頼はBot内で抽選します。';
  const result=!r?'**まだ試験していません**':`${r.checkedAt?`確認 <t:${Math.floor(r.checkedAt/1000)}:R>\n`:''}**${success?'接続成功 · Jevから応答を受信':'試験を完了できませんでした'}**\n${r.model?`使用モデル **${r.model}**\n`:''}${r.elapsedMs!==null?`所要時間 **${r.elapsedMs.toLocaleString('ja-JP')}ms**${r.attempts.length?'（通信・判定を含む）':''}\n`:''}${success?`判定値 **${r.score.toFixed(4)}** · 閾値 ${beatApiDiceThreshold.toFixed(2)}\nチャットなら **${r.status==='allow'?'返信する判定':'見送る判定'}** です。`:failures[r.status]??failures['invalid-response']}${r.retryAfterSeconds?`\n待機の目安 **${r.retryAfterSeconds}秒**`:''}`;
  const b=(action,label)=>new ButtonBuilder().setCustomId(`admin:${s.id}:${action}`).setLabel(label).setStyle(ButtonStyle.Secondary);
  return payload('Jev / 接続試験',`${result}\n\n**送信する固定の例文**\n「${beatApiDiceSample}」\n\n${setup}\n\n${instructions}`,{...(r?{state:success?'success':'warning'}:{}),components:[new ActionRowBuilder().addComponents(b(`jev-run:${s.jevToken}`,r?'もう一度試す':'Jevを試す').setStyle(ButtonStyle.Primary).setDisabled(!config?.configured),b('nav-diagnostics','診断へ戻る'))]});
}
