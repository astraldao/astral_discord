import {ActionRowBuilder,ButtonBuilder,ButtonStyle} from 'discord.js';
import {beatApiPaidModel,beatApiDiceSample,beatApiDiceThreshold,formatDiceScore,safeDiceJudgeState,diceJudgeBreakdown} from './beatapi-dice.js';
import {themed} from './ui.js';
const {payload}=themed('admin');
const failures={disabled:'APIキーが未設定です。ホスティング側のBEATAPI_API_KEYを設定し、プロセス全体を再起動してください。','configuration-error':'起動設定のモデル名を確認してください。有料モデル jev-1.14 に対応しています。','free-retired':'BeatAPIの無料Jevは提供を終了しました。無料限定の設定ではローカルのダイスだけを使います。','rate-limit':'APIの回数制限です。待機後にもう一度試してください。','no-credits':'有料版の残高が不足しています。BeatAPIの残高を確認してください。','http-error':'APIがエラーを返しました。キー・モデルの利用権限を確認してください。','invalid-response':'通信または応答の形式を確認できませんでした。接続先の稼働状況を確認してください。',timeout:'3秒以内に応答を確認できませんでした。自動再送はしません。',busy:'チャットの判定処理が混雑しています。少し待って試してください。',cooldown:'APIへの送信を待機中です。待機後にもう一度試してください。','test-cooldown':'接続試験は10秒に1回です。少し待って試してください。',cancelled:'権限または画面の状態が変わったため、送信を中止しました。'};
export function safeJevProbe(raw){
  if(!raw||typeof raw!=='object'||Array.isArray(raw))return null;
  const status=['allow','deny','uncertain'].includes(raw.status)||typeof raw.status==='string'&&Object.hasOwn(failures,raw.status)?raw.status:'invalid-response';
  const finite=(n,max)=>Number.isFinite(n)&&n>=0&&n<=max;
  return {status,model:raw.model===beatApiPaidModel?raw.model:null,score:finite(raw.score,1)?raw.score:null,attempts:Array.isArray(raw.attempts)?raw.attempts.slice(0,1).filter(m=>m===beatApiPaidModel):[],elapsedMs:finite(raw.elapsedMs,3600000)?Math.round(raw.elapsedMs):null,checkedAt:finite(raw.checkedAt,8640000000000000)?Math.floor(raw.checkedAt):null,retryAfterSeconds:Number.isInteger(raw.retryAfterSeconds)&&finite(raw.retryAfterSeconds,600)?raw.retryAfterSeconds:0};
}
const previewMessages={
  local:'**Bot内で抽選** · Jevへの送信なし',
  guide:'**入力案内を返信** · 式の指定や上限を確認してください。',
  judge:`**Jevの判定対象** · 判定値が${beatApiDiceThreshold}以上ならBot内で抽選します。`,
  'judge-guide':`**Jevの判定対象** · 判定値が${beatApiDiceThreshold}以上なら入力案内を返します。`,
  length:'**反応なし** · 文章は30文字未満が対象です。式だけの投稿は別に判定します。',
  protected:'**反応なし** · 引用やリンク、IDなどを除いた判定対象がありません。',
  nonrequest:'**反応なし** · 結果の報告や説明、許可の確認などと判断しました。',
  unrelated:'**反応なし** · ダイスの依頼に関係する式や言葉がありません。',
};
function previewSummary(reason,config,dice){
  if(typeof reason!=='string'||!Object.hasOwn(previewMessages,reason))return '「文章を確認」で投稿時の振り分けを確認できます。';
  const lines=[previewMessages[reason]];
  if(dice?.enabled===false)lines.push('現在はチャットダイスがOFFです。');
  else{
    if(reason.startsWith('judge')){
      if(!config?.configured)lines.push('現在の設定ではJevを使えないため見送ります。');
      else if(config.retryAfterSeconds)lines.push(`新規のAPI送信はあと約${config.retryAfterSeconds}秒待機します。`);
    }
    if(dice?.fullContent===false)lines.push('現在はBotへのメンションが必要です。');
  }
  return lines.join('\n');
}
export function jevDiagnosticsScreen(s){
  const config=safeDiceJudgeState(s.jevConfig),r=safeJevProbe(s.jevResult),success=r&&['allow','deny','uncertain'].includes(r.status)&&r.model&&r.score!==null;
  const preview=previewSummary(s.jevPreview,config,s.diagnostics?.dice);
  const setup=config?.configured?`「有料で試す」で固定例文「${beatApiDiceSample}」だけを **${config.model}** に送ります。BeatAPIの利用料がかかります。サブではメインの管理者権限も必要です。`:failures[config?.last]??failures.disabled;
  const failure=r?.status==='timeout'&&!r.attempts.length&&!r.model?'送信前の確認に時間がかかりました。Jevへは送っていません。':failures[r?.status]??failures['invalid-response'];
  const result=!r?'':`${r.checkedAt?`確認 <t:${Math.floor(r.checkedAt/1000)}:R>\n`:''}**${success?'接続成功 · Jevから応答を受信':'試験を完了できませんでした'}**\n${r.model?`使用モデル **${r.model}**\n`:''}${r.elapsedMs!==null?`所要時間 **${r.elapsedMs.toLocaleString('ja-JP')}ms**${r.attempts.length?'（通信・判定を含む）':''}\n`:''}${success?`判定値 **${formatDiceScore(r.score,4)}** · 閾値 ${beatApiDiceThreshold.toFixed(2)}\nチャットなら **${r.status==='allow'?'返信する判定':'見送る判定'}** です。`:failure}${r.retryAfterSeconds?`\n待機の目安 **${r.retryAfterSeconds}秒**`:''}`;
  const b=(action,label)=>new ButtonBuilder().setCustomId(`admin:${s.id}:${action}`).setLabel(label).setStyle(ButtonStyle.Secondary);
  const controls=new ActionRowBuilder().addComponents(
    b(`form-jev-preview:${s.jevToken}`,'文章を確認').setStyle(ButtonStyle.Primary),
    b(`jev-run:${s.jevToken}`,'有料で試す').setDisabled(!config?.configured),
  );
  const m=payload('Jevを試す',`**文章の確認（無料）**\n${preview}\n入力文はBeatAPIに送りません。抽選や投稿も行いません。\n\n**接続試験（有料）**\n${setup}${r?`\n\n${result}`:''}`,{...(r?{state:success?'success':'warning'}:{}),components:[controls,new ActionRowBuilder().addComponents(b('nav-diagnostics','診断へ'))]});
  const fields=diceJudgeBreakdown(config);
  if(fields.length)m.embeds[0].addFields(...fields);
  return m;
}
