import {safeStartup,startupLine} from './startup.js';
import {freeStartStats,freeStartLine,gapStats,gapLine} from './backup-timing.js';
import {safeInteractionTiming,interactionSummary} from './interaction-timing.js';
import {actionPicker} from './compact-controls.js';
import {safeDiceActivity,diceActivitySummary} from './dice-activity.js';
import {safeDiceJudgeState,diceJudgeSummary} from './beatapi-dice.js';
import {stat,readdir} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {ActionRowBuilder,ButtonBuilder,ButtonStyle,PermissionFlagsBits as P,ChannelType} from 'discord.js';
import {themed} from './ui.js';
import {systemCapacity,capacitySummary} from './system-capacity.js';
import {safeBackupFailure,backupFailureSummary} from './backup-fault.js';
const {payload}=themed('admin');
const exists=async(path,kind)=>{try{const s=await stat(path);return kind==='file'?s.isFile():s.isDirectory();}catch{return false;}};
export async function voiceComponents(root=process.cwd(),env=process.env){
  const base=resolve(root,env.VOICEVOX_ROOT||'voicevox');
  const python=env.VOICEVOX_PYTHON || join(root,'.voicevox-venv/bin/python');
  let libraries=[];try{libraries=await readdir(join(base,'onnxruntime/lib'));}catch{}
  const enhanced=join(base,'dict/japanese-plus'),fallback=join(base,'dict/open_jtalk_dic_utf_8-1.11');
  const dictionary=env.VOICEVOX_DICTIONARY?resolve(root,env.VOICEVOX_DICTIONARY):await exists(join(enhanced,'sys.dic'),'file')?enhanced:fallback;
  return {python:await exists(resolve(root,python),'file'),runtime:libraries.some(n=>/^libvoicevox_onnxruntime.*\.(so(?:\.\d+)*|dylib)$/.test(n)),model:await exists(join(base,'models/vvms/0.vvm'),'file'),dictionary:await exists(join(dictionary,'sys.dic'),'file')};
}
function playbackStats(backup){
  const m=backup.metrics,valid=n=>Number.isSafeInteger(n)&&n>=0;
  if(!backup.active||!m||!valid(m.started)||!valid(m.overBudget)||m.overBudget>m.started||!valid(m.dropped))return null;
  const stats={started:m.started,overBudget:m.overBudget,dropped:m.dropped,paused:backup.paused===true};
  const free=freeStartStats(m),gap=gapStats(m);
  if(free)stats.free=free;
  if(gap)stats.gap=gap;
  if(valid(m.reused)&&m.reused<=m.started)stats.reused=m.reused;
  if(valid(backup.waiting)&&backup.waiting<=8)stats.waiting=backup.waiting;
  if(m.started&&valid(m.lastMs)&&valid(m.lastParts?.queuedMs)&&m.lastParts.queuedMs<=m.lastMs){
    stats.lastMs=m.lastMs;stats.queuedMs=m.lastParts.queuedMs;
  }
  return stats;
}
function playbackSummary(stats){
  if(!stats)return '';
  const lines=[`${stats.paused?'一時停止中':'待機'}${stats.waiting===undefined?'':` ${stats.waiting}/8件`} · 読み飛ばし ${stats.dropped}件`];
  if(!stats.started)lines.push('まだ再生開始の記録はありません。');
  else{
    lines.push(`受信から300ms以内に再生開始 **${stats.started-stats.overBudget}/${stats.started}件**`);
    if(stats.free)lines.push(freeStartLine(stats.free));
    if(stats.gap)lines.push(gapLine(stats.gap));
    if(stats.lastMs!==undefined)lines.push(`直近 **${stats.lastMs}ms** · 順番待ち ${stats.queuedMs}ms · 待機後の処理 ${stats.lastMs-stats.queuedMs}ms`);
    if(stats.reused)lines.push(`同じ短文の音声を再利用 **${stats.reused}件**`);
    lines.push('今回の読み上げ開始以降の記録です。端末までの通信時間は含みません。');
  }
  return lines.join('\n')+'\n';
}
export function createDiagnostics({settings,guild,version,pendingCount,components=()=>voiceComponents(),interactionTiming=()=>null,startup=()=>null,backupState=()=>({enabled:false,active:false}),diceState=()=>null,capacity=systemCapacity}){
  return async()=>{
    const c=settings.get(),[voice,spec,fresh,bot]=await Promise.all([components(),capacity(),guild.channels.fetch(),guild.members.fetchMe({force:true})]);
    const ids=[...(c.lobbyId?[c.lobbyId]:[]),...c.targetIds];
    const channels=ids.map(id=>{
      const channel=(fresh??guild.channels.cache).get(id),lobby=id===c.lobbyId;
      if(channel?.type!==ChannelType.GuildVoice)return {id,lobby,status:'VCが見つかりません'};
      const permissions=channel.permissionsFor(bot),requirements=[[P.ViewChannel,'閲覧'],[P.Connect,'接続'],[P.MoveMembers,'メンバー移動'],[P.SendMessages,'送信'],[P.EmbedLinks,'埋め込み'],...(lobby?[[P.ReadMessageHistory,'履歴']]:c.voice?[[P.Speak,'発言']]:[])];
      const missing=requirements.filter(([bit])=>!permissions?.has(bit)).map(([,name])=>name);
      return {id,lobby,status:missing.length?`不足：${missing.join('・')}`:'必要な権限あり'};
    });
    // A whitelist, never environment variables, raw exceptions, TXT or email.
    const backup=backupState(),dice=diceState(),judge=safeDiceJudgeState(dice?.judge),diceActivity=safeDiceActivity(dice?.activity),lastFailure=safeBackupFailure(backup.lastFailure),stats=playbackStats(backup);
    const timing=safeInteractionTiming(interactionTiming()),boot=safeStartup(startup());
    return {checkedAt:Date.now(),...(boot?{boot}:{}),...(timing?{timing}:{}),version,node:process.version,uptime:Math.floor(process.uptime()/60),pending:pendingCount(),...(dice?{dice:{enabled:dice.enabled===true,fullContent:dice.fullContent===true,...(judge?{judge}:{}),...(diceActivity?{activity:diceActivity}:{})}}:{}),voiceEnabled:c.voice,voice,channels,capacity:spec,backup:{enabled:backup.enabled===true,active:backup.active===true,...(lastFailure?{lastFailure}:{}),...(stats?{stats}:{})}};
  };
}
export const diagnosticTabs={overview:'概要',audio:'音声・読み上げ',dice:'ダイス・Jev',channels:'VC・権限',capacity:'実行環境',response:'操作の応答時間'};
const voiceLabels={python:'Python実行ファイル',runtime:'音声ランタイム',model:'ずんだもんモデル',dictionary:'日本語辞書'};
const needsCheck=c=>c.status!=='必要な権限あり';
const judgeHelp={
  'configuration-error':'BeatAPIのモデル設定を確認してください。',
  'no-credits':'BeatAPIの残高を確認してください。明確なダイス依頼はローカル判定で使えます。',
  'http-error':'BeatAPIの稼働状況とAPIキーの設定を確認してください。',
  'rate-limit':'回数制限中です。「ダイス・Jev」で待ち時間を確認してください。',
  'invalid-response':'BeatAPIから有効な応答を受け取れませんでした。時間をおいて状態を確認してください。',
  'preflight-timeout':'送信前の確認に時間がかかりました。Discordの接続状況を確認してください。Jevへは送っていません。',
  timeout:'応答が時間内に届きませんでした。サーバーの負荷とネットワークを確認してください。',
};
export function diagnosticActions(s){
  if(s.view==='diagnostics')return [...Object.entries(diagnosticTabs).map(([tab,label])=>({value:`diagnostics-tab-${tab}`,label,description:tab==='overview'?'確認したい項目と全体の状態':`${label}の詳細を見る`,default:!s.issuesOnly&&tab===(s.diagnosticTab??'overview')})),
    ...(['overview','channels'].includes(s.diagnosticTab??'overview')&&(s.issuesOnly||s.diagnostics?.channels.some(needsCheck))?[{value:'diagnostics-issues',label:'要確認のVCだけ',description:'権限の不足・見つからないVCを確認',default:!!s.issuesOnly}]:[]),
    ...(s.diagnosticTab==='dice'?[]:[{value:'open-jev',label:'Jevを試す',description:'文章の確認（無料）と接続試験（有料）'}]),{value:'diagnostics-help',label:'対処の手順',description:'確認結果から次の操作を探す'},{value:'open-security',label:'脆弱性診断',description:'依存パッケージの診断画面を開く'}];
  if(s.view==='diagnostics-help')return [{value:'nav-vc',label:'VC設定',description:'ロビーと行き先を確認する'},{value:'nav-audio',label:'音声設定',description:'参加告知・音量・導入手順'},{value:'open-runtime',label:'ENV・起動設定',description:'読み上げの有効化・スレッド数'}];
  return [];
}
export function diagnosticsScreen(s){
  const d=s.diagnostics;if(!d)throw new Error('診断を開き直してください。');
  const tab=Object.hasOwn(diagnosticTabs,s.diagnosticTab)?s.diagnosticTab:'overview',missing=Object.keys(voiceLabels).filter(key=>!d.voice[key]),channels=d.channels.filter(needsCheck),judge=safeDiceJudgeState(d.dice?.judge);
  const issues=[...(!d.channels.length?['VCが未設定です']:channels.length?[`VC・権限 ${channels.length}件を確認してください`]:[]),...(missing.length&&(d.voiceEnabled||d.backup?.enabled)?[`音声の構成要素 ${missing.length}項目が未確認です`]:[]),...(d.backup?.lastFailure?['読み上げの直前の停止理由を確認できます']:[]),...(judgeHelp[judge?.usage?.blockedBy??judge?.last]?['Jevの直前の状態を確認してください']:[])];
  const timing=safeInteractionTiming(d.timing);
  const startup=safeStartup(d.boot);
  if(startup?.issues.length)issues.push('起動時のパネル確認に失敗 · 「実行環境」で対象を確認できます');
  if(timing?.failed)issues.push(`操作の応答エラー ${timing.failed}件 · 「操作の応答時間」で確認できます`);
  const shown=s.issuesOnly?channels:d.channels;
  const pages=tab==='channels'?Math.max(1,Math.ceil(shown.length/5)):1;s.page=Math.max(0,Math.min(s.page??0,pages-1));
  let body=`${d.checkedAt?`確認 <t:${Math.floor(d.checkedAt/1000)}:R> · `:''}Bot v${d.version}\n\n`,state='normal';
  if(tab==='overview'){
    state=issues.length?'warning':'normal';body+=`**${issues.length?`確認したい項目 ${issues.length}件`:'確認した範囲に不足はありません'}**\n${issues.map(x=>`• ${x}`).join('\n')||'ファイルと権限の確認結果です。接続・再生は利用時に確認してください。'}\n\n**音声告知** ${d.voiceEnabled?'ON':'OFF'} · 構成要素 ${4-missing.length}/4確認\n${d.backup?`**読み上げ** 起動設定 ${d.backup.enabled?'ON':'OFF'} · ${d.backup.active?'使用中':'停止中'}\n`:''}${d.dice?`**ダイス** ${d.dice.enabled?'ON':'OFF'} · ${d.dice.fullContent?'通常投稿に対応':'Botメンション付き投稿に対応'}\n`:''}${judge?`**Jev** ${judge.last==='free-retired'?'無料版終了 · ローカル判定のみ':!judge.configured?'未有効':judge.lastModel?`直前 ${judge.lastModel}${judge.usage?` · チャット送信${judge.usage.chat}件 · 試験${judge.usage.probes}件`:''}`:`${judge.model} · 接続未確認`}\n`:''}**VC** ${d.channels.length}件 · 権限確認 ${d.channels.length-channels.length}件\n\n${d.capacity?`${capacitySummary(d.capacity)}\n\n`:''}詳しい結果は選択欄で切り替えられます。`;
  }else if(tab==='audio'){
    body+=`**音声告知** ${d.voiceEnabled?'ON':'OFF'}\n${Object.entries(voiceLabels).map(([key,label])=>`${d.voice[key]?'✓':'?'} ${label} · ${d.voice[key]?'確認済み':'未確認・不足'}`).join('\n')}\n\n${d.backup?`**バックアップ読み上げ**\n起動設定 ${d.backup.enabled?'ON':'OFF'} · ${d.backup.active?'使用中':'停止中'}\n${playbackSummary(d.backup.stats)}${d.backup.active?'操作は /menu → 読み上げ から。':d.backup.enabled?'VCに参加し、読みたいチャンネルで /menu → 読み上げ → 開始。':'有効化は音声設定の手順から確認できます。'}\n\n`:''}${d.backup?.lastFailure?`**直前の停止**\n${backupFailureSummary(d.backup.lastFailure)}\n\n`:''}ファイルの存在の確認結果です。PythonをPATHから使う場合は未確認と表示されます。合成・変換の処理速度は「速度を測る」から確認できます。VC接続・再生試験は含みません。`;state=d.backup?.lastFailure?'warning':'normal';
  }else if(tab==='dice'){
    body+=d.dice?`**チャットダイス** ${d.dice.enabled?'ON':'OFF'}\n${d.dice.fullContent?'通常投稿に対応しています。':'Botメンション付き投稿に対応。通常投稿を使うにはPortalでMessage Content Intentを有効にして再起動します。'}\n\n${d.dice.activity?diceActivitySummary(d.dice.activity)+'\n\n':''}${judge?diceJudgeSummary(judge,{compact:true}):'Jevの状態は未確認です。'}\n\n診断を開くだけではAPIを呼びません。「Jevを試す」では判定分布・文章確認は無料、接続試験は有料です。`:'ダイスの状態は未確認です。';
  }else if(tab==='response'){
    state=timing?.failed?'warning':'normal';body+=interactionSummary(timing);
  }else if(tab==='channels'){
    state=channels.length?'warning':'normal';
    body+=`**${s.issuesOnly?'要確認のVC':'設定済みVC'} ${shown.length}件** · ${s.page+1}/${pages}ページ\n必要な権限あり ${d.channels.length-channels.length}件 · 要確認 ${channels.length}件\n\n${shown.slice(s.page*5,s.page*5+5).map(c=>`**${c.lobby?'ロビー':'入室先'}** <#${c.id}>\n${c.status}`).join('\n\n')||(s.issuesOnly&&d.channels.length?'要確認のVCはありません。': 'VC設定でロビーと入室先を登録してください。')}\n\n${s.issuesOnly?'「VC・権限」で全件を表示します。':'VCへの接続試験は行いません。'}`;
  }else body+=`**実行環境**\n${capacitySummary(d.capacity)}\n\n**Node** ${d.node}\n**稼働時間** ${d.uptime}分\n**入室予約** ${d.pending}件${startup?`\n\n${startupLine(startup)}`:''}\n\n値は診断した時点の内容です。速度の実測は「速度を測る」から確認できます。`;
  const b=(action,label)=>new ButtonBuilder().setCustomId(`admin:${s.id}:${action}`).setLabel(label).setStyle(ButtonStyle.Secondary);
  return payload(`動作診断 / ${diagnosticTabs[tab]}`,body,{state,components:[
    actionPicker(`admin:${s.id}:diagnostics-action`,diagnosticActions({...s,view:'diagnostics',diagnosticTab:tab}),'表示・対処を選ぶ'),
    ...(pages>1?[new ActionRowBuilder().addComponents(b('diagnostics-prev','前のページ').setDisabled(s.page===0),b('diagnostics-next','次のページ').setDisabled(s.page===pages-1))]:[]),
    tab==='dice'?new ActionRowBuilder().addComponents(b('open-jev','Jevを試す').setStyle(ButtonStyle.Primary),b('diagnose','診断を更新')):
    new ActionRowBuilder().addComponents(b('diagnose','診断を更新').setStyle(tab==='audio'?ButtonStyle.Secondary:ButtonStyle.Primary),b('measure-voice','速度を測る').setStyle(tab==='audio'?ButtonStyle.Primary:ButtonStyle.Secondary)),
    new ActionRowBuilder().addComponents(b('nav-category-operations','運用・管理へ')),
  ]});
}

export function diagnosticsHelpScreen(s){
  const d=s.diagnostics;if(!d)throw new Error('診断を更新してから対処の手順を開いてください。');
  const missing=['python','runtime','model','dictionary'].filter(key=>!d.voice[key]),channels=d.channels.filter(needsCheck);
  const findings=[];
  if(!d.channels.length)findings.push('**1. VC設定をはじめる**\nロビーと入室先を登録してから、動作診断を更新してください。');
  if(channels.length)findings.push(`**VC・権限の確認 ${channels.length}件**\nVC設定で削除済みのチャンネルを選び直し、Botの閲覧・接続・移動・送信・発言権限を確認してください。`);
  if(missing.length&&(d.voiceEnabled||d.backup?.enabled))findings.push(`**音声の構成要素が${missing.length}項目未確認**\n音声設定の導入手順を確認してください。PythonをPATHから使う場合など、未確認だけで故障とは断定できません。`);
  if(d.backup?.lastFailure)findings.push('**読み上げの停止を確認**\n音声設定・起動設定と処理速度の測定を確認してください。停止理由は動作診断に表示しています。');
  if(d.dice?.enabled&&!d.dice.fullContent)findings.push('**ダイスが通常投稿に反応しない場合**\nBotをメンションして試してください。通常投稿へ対応するには、Developer PortalでMessage Content Intentを有効化し、Botを再起動してください。設定を確認から返信のON/OFFも変更できます。');
  const judge=safeDiceJudgeState(d.dice?.judge),last=judge?.usage?.blockedBy??judge?.last;
  const advice=last==='free-retired'?'Jevの無料版は提供を終了しました。無料限定の設定ではローカル判定だけが動き、課金は発生しません。':judgeHelp[last];
  if(advice)findings.push(`**ダイス・Jev**\n${advice}`);
  if(!findings.length)findings.push('**確認項目に不足は見つかりませんでした**\n音声が遅い場合は処理速度を測定し、確認後に動作診断を更新してください。ファイルや権限の確認だけで実際の接続や再生を保証するものではありません。');
  const b=(a,label)=>new ButtonBuilder().setCustomId(`admin:${s.id}:${a}`).setLabel(label).setStyle(ButtonStyle.Secondary);
  return payload('動作診断 / 対処の手順',findings.join('\n\n')+'\n\n必要な設定を選択欄から開き、内容を確認してください。',{components:[
    new ActionRowBuilder().addComponents(b('measure-voice','速度を測る').setStyle(ButtonStyle.Primary),b('diagnose','診断を更新')),
    actionPicker(`admin:${s.id}:diagnostics-action`,diagnosticActions({...s,view:'diagnostics-help'}),'確認したい設定を選ぶ'),
    new ActionRowBuilder().addComponents(b('nav-diagnostics','診断へ戻る')),
  ]});
}
