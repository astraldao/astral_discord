import {optionText} from './compact-controls.js';
import {reviewableRoleOrder} from './server-copy-role-recovery.js';
import {preservedChannelIds} from './server-copy-channel-reuse.js';
import {reviewableChannelFailure,blockedChannelId} from './server-copy-channel-recovery.js';
import {copyDiagnosticsText} from './server-copy-diagnostics.js';
import {recoverableAutoMod} from './server-copy-automod-recovery.js';
import {reviewablePreparation} from './server-copy-review.js';
import {copyStepInfo,copyStepLabel} from './server-copy-steps.js';
import {networkRead,networkWrite,networkDiagnostic,NetworkPanelError} from './server-network-fault.js';
import {randomUUID} from 'node:crypto';
import {ActionRowBuilder,ButtonBuilder,ButtonStyle,StringSelectMenuBuilder,ModalBuilder,TextInputBuilder,TextInputStyle,MessageFlags,GatewayIntentBits,PermissionFlagsBits as P} from 'discord.js';
import {themed,text,acknowledgePrivate,adminHomeButton} from './ui.js';
import {ServerNetworkError,networkMessage,snowflake} from './server-network-store.js';
import {inspectCopy} from './server-copy.js';
import {describePostLimit,linkLimits} from './thread-mirror-limits.js';
import {inspectMirror} from './thread-mirror.js';
const {payload}=themed('admin'),row=(...c)=>new ActionRowBuilder().addComponents(...c);
const states={active:'同期中',paused:'一時停止',copying:'コピー中',complete:'完了',stopped:'停止',uncertain:'結果不明'};
const reasons={READY:'待機',MANUAL:'管理者の操作',RESTART:'再起動後の確認',LIMIT:'上限に到達',PERMISSION:'権限・添付の取得・参照先・APIを確認',SOURCE_MISSING:'同期元を確認',API_UNKNOWN:'送信結果が不明：自動再送なし',STORAGE:'保存を確認',STOPPED:'停止',COMPLETE:'完了'};
export function createServerNetworkUI({client,store,authority,ensureRuntime,copier,mirror,now=Date.now,onDiagnostic=()=>{}}){
 const sessions=new Map();
 const button=(s,action,label,style=ButtonStyle.Secondary)=>new ButtonBuilder().setCustomId(`servers:${s.id}:${s.turn}:${action}`).setLabel(label).setStyle(style);
 const get=(id,i,turn)=>{
  const s=sessions.get(id),message='この画面は終了しています。/admin の「サーバー連携」から開き直してください。';
  if(!s||s.expires<=now())throw new NetworkPanelError('SCREEN_EXPIRED',message);
  if(s.owner!==i.user.id||s.guild!==i.guildId||s.channel!==i.channelId)throw new NetworkPanelError('ACCESS_REQUIRED',message);
  if(String(s.turn)!==turn)throw new NetworkPanelError('SCREEN_CHANGED',message);
  return s;
 };
 async function access(i){const d={primary:store.primary,sub:store.sub};if(![d.primary,d.sub].includes(i.guildId))throw new ServerNetworkError('連携元またはサブサーバーから操作してください。');const side=i.guildId===d.primary?'main':'sub',guild=await networkRead(`${side}-guild`,()=>client.guilds.fetch(i.guildId)),member=await networkRead(`${side}-member`,()=>guild.members.fetch({user:i.user.id,force:true})),channel=await networkRead(`${side}-origin`,()=>guild.channels.fetch(i.channelId,{force:true}));if(!member.permissions.has(P.Administrator)||!channel?.permissionsFor(member)?.has(P.ViewChannel))throw new NetworkPanelError('ACCESS_REQUIRED','現在のチャンネルで管理者権限が必要です。');if(d.sub)await authority(i.user.id);return d;}
 const valid=s=>{if(s.expires<=now())throw new NetworkPanelError('SCREEN_EXPIRED','確認の有効期限が切れました。');};
 const check=(s,i)=>async()=>{valid(s);await access(i);valid(s);};
 function linkOptions(s,d){
  const channels=client.guilds.cache?.get(s.guild)?.channels.cache;
  const ranked=d.links.map((l,n)=>{
   const local=s.guild===d.primary?l.source:l.target;
   const name=channels?.get(local)?.name?.replace(/[\p{Cc}\p{Bidi_Control}]/gu,'').trim();
   // Keep the original number stable and never look up names on the opposite server.
   const label=`連携 ${n+1} · ${name?'#'+name:local}`;
   const unresolved=l.state==='paused'&&l.operation;
   const status=unresolved?'結果確認待ち':mirror.checking?.(l.id)?'差分を確認中':states[l.state];
   const rank=unresolved?0:l.state==='paused'?1:l.heldCount?2:3;
   return {rank,value:l.id,label:optionText(label),
    description:`${status}${l.heldCount?` · 保留 ${l.heldCount}件`:''} · ${l.source} → ${l.target}`};
  });
  return ranked.sort((a,b)=>a.rank-b.rank).map(({rank,...option})=>option);
 }
 function screen(s,note=''){
  const d={primary:store.primary,sub:store.sub,copies:store.copyRecords(),links:store.panelLinks(s.view==='link'?s.selected:null)};let warning=false,title='サーバー連携',description=d.sub?`**メイン** ${d.primary}\n**サブ** ${d.sub}\n\n各サーバーで /menu と /admin が使えます。予定表はメインと同期します。投稿先・表示月、チップ・読み方・VC設定はサーバーごとに管理します。`:'**サブサーバーを追加**\n同じBotをサブに招待し、両サーバーで実行者とBotを管理者にしてください。\n\n追加後はサブでも同じメニューが使えます。予定表はメインと同期し、共有先はサブで選びます。設定・台帳は分離します。';
  const operations=d.sub?[['activate','サブのメニューを確認・有効化','初期化に失敗したときに再登録'],['copy','構成をコピー','サブの既存構成を削除し、メインから再構築'],['link','スレッド同期を追加','指定チャンネルからサブへ片方向に反映'],['diagnose-copy','コピーの動作診断','コミュニティ・2FA要件・AutoMod一覧を読取り確認']]:[['bind','サブサーバーを登録','招待済みのサーバーIDを入力']];
  if(s.guild===d.primary&&d.copies.some(c=>c.owner===s.owner&&reviewablePreparation(c)))operations.push(['review-copy','準備の状態を確認','最初のオンボーディングで停止した記録を確認・Discordへの書込みなし']);
  if(s.guild===d.primary&&d.copies.some(c=>c.owner===s.owner&&recoverableAutoMod(c)))operations.push(['automod-recovery','AutoModの結果を確認','削除待ちのルールをIDで照合・確認だけでは削除しません']);
  if(s.guild===d.primary&&d.copies.some(c=>c.owner===s.owner&&reviewableChannelFailure(c)))operations.push(['review-channel','50074の停止を確認','対象IDと停止記録を照合・既存チャンネルは削除しません']);
  if(s.guild===d.primary&&d.copies.some(c=>c.owner===s.owner&&reviewableRoleOrder(c)))operations.push(['review-role-order','ロール順の停止を確認','50013の記録と現在の階層を確認・削除やコピーは実行しません']);
  let components=[],fields=[];
  if(s.view==='confirm-bind'){title='サブサーバーを確認';description=`**${text(s.targetName)}**\nID ${s.target}\n\nこのサーバーに2コマンドを登録します。予定表はメインと同期し、公開するチャンネルはサブで確認します。Bot設定・チップは分離し、既存データを保持します。`;components=[row(button(s,'save-bind','サブを有効にする',ButtonStyle.Primary),button(s,'home','変更せず戻る'))];}
  else if(s.view==='confirm-copy'){
   const p=s.plan;const retained=Object.entries(p.reset?.reuseChannels??{});for(let at=0;at<retained.length;at+=10)fields.push({name:`保持ID ← 設定のコピー元${retained.length>10?` (${at/10+1})`:''}`,value:retained.slice(at,at+10).map(([from,to])=>`${to} ← ${text(String(p.snapshot?.channels?.find(c=>c.id===from)?.name??'チャンネル').slice(0,24))} · ${from}`).join('\n')});title=p.mode==='replace'?'削除してコピー / 最終確認':'構成コピー / 最終確認';description=`**メイン → サブ**\nコピー先 ${d.sub}\nロール **${p.counts.roles}** · チャンネル **${p.counts.channels}** · タグ **${p.counts.tags}** · 質問 **${p.counts.prompts}**\n絵文字 **${p.counts.emojis}** · スタンプ **${p.counts.stickers}** · サウンド **${p.counts.sounds}** · AutoMod **${p.counts.moderation}**\n\n**サブのサーバー名・基本設定・@everyone権限を変更します。**\n${p.mode==='replace'?`**削除対象**\nチャンネル ${p.reset.channels.length}（保持 ${Object.keys(p.reset.reuseChannels??{}).length}件は既存IDへ設定コピー・過去投稿は残ります） · 通常ロール ${p.reset.roles.length} · AutoMod ${p.reset.moderation.length}（保護ルール ${p.reset.protectedModeration?.length??0}件は既存IDへ設定コピー）\n絵文字 ${p.reset.emojis.length} · スタンプ ${p.reset.stickers.length} · サウンド ${p.reset.sounds.length}\n**既存の投稿・スレッドも失われ、元に戻せません。**`:'チャンネル・ロールは追加し、既存チャンネルは削除しません。'}\nBot内の予定・チップはコピーしません。\n\n${p.warnings.map(w=>`• ${w}`).join('\n')}\n\nコピー中は画面の期限を延長します。途中失敗時は作成済みを残し、自動再実行しません。`;components=[row(button(s,'save-copy',p.mode==='replace'?'削除内容を確認…':'構成コピーを実行',ButtonStyle.Danger),button(s,'home','実行せず戻る'))];
  }else if(s.view==='confirm-link'){
   title='スレッド同期 / 公開範囲を確認';description=`**${text(s.pair.source.name)} → ${text(s.pair.target.name)}**\n同期元 ${s.pair.source.id}\n同期先 ${s.pair.target.id}\n\n新規投稿・編集・削除、スレッド名・タグ・アーカイブ/ロックを片方向に反映します。**同期先の閲覧者にも内容が公開されます。** 両チャンネルの閲覧権限を確認してください。\n\n開始・再開時は最近20スレッド×各50投稿を確認。過去全履歴の移行ではありません。本文とスレッド名に説明やIDを追加せず、添付の合計が10 MiB以内なら原本を送ります。超えたときは対応画像を同じ形式で圧縮します。投稿者はBot、日時は同期時刻です。リアクション・投票・スタンプ・操作部品・非公開スレッドは再現できません。\n\n再起動後は権限と最近の差分を確認して再開します。結果不明時は停止します。通信のため同時反映・到着時間は保証できません。`;components=[row(button(s,'save-link','公開範囲を確認して同期',ButtonStyle.Primary),button(s,'home','同期せず戻る'))];
  }else if(s.view==='copy-diagnostics'){
   title='コピーの動作診断';const previous=d.copies.find(c=>!c.review&&c.lastFailure);description=(previous?`**前回の停止** ${copyStepLabel(previous.lastFailure.step)} / ${previous.lastFailure.code}\n\n`:'')+copyDiagnosticsText(s.copyDiagnosis);components=[row(button(s,'diagnose-copy','診断を更新',ButtonStyle.Primary),button(s,'home','サーバー連携へ'))];
  }else if(s.view==='automod-recovery'){
   const p=s.autoMod;title='AutoMod / 結果の確認';description=`**対象サブ** ${p.target}\n**ルールID** ${p.rule}\n\n${p.protected?`**コミュニティの標準メンションルールです**\n${text(p.name)} · 種別 ${p.trigger}\n\nこのルールはDiscordの制約で削除できません。残したまま記録を確認済みにし、新しいコピーでメインの設定へ上書きします。手動削除も不要です。`:p.exists?`**まだ残っています**\n${text(p.name)} · 種別 ${p.trigger} · ${p.enabled?'有効':'無効'}\n\nBotから削除できない場合は、サブの「サーバー設定 → AutoMod」でこのルールを手動削除し、「削除後に再確認」を押してください。無効化だけでは削除済みになりません。\n\nBotで削除する場合は、サブIDを入力してこの1件だけ再試行します。`:'**このルールは削除済みです**\nDiscordの一覧から同じIDがないことを確認しました。削除APIは再送しません。'}\n\n結果を確認できた記録は履歴に残します。新しいコピーには、改めて削除内容の確認とサブID入力が必要です。`;components=[row(...(p.exists&&!p.protected?[button(s,'automod-recheck','削除後に再確認',ButtonStyle.Primary)]:[]),button(s,p.protected?'automod-preserve':p.exists?'automod-resolve':'automod-archive',p.protected?'保護ルールを残して進む':p.exists?'Botで削除…':'確認結果を記録する',p.exists&&!p.protected?ButtonStyle.Danger:ButtonStyle.Primary),button(s,'home','サーバー連携へ'))];
  }else if(s.view==='link'){
   const l=d.links.find(l=>l.id===s.selected);if(!l)throw new ServerNetworkError('同期設定を選び直してください。');
   const held=l.held,pages=Math.ceil(held.length/4);
   s.heldPage=Math.min(Math.max(0,s.heldPage??0),Math.max(0,pages-1));
   title='スレッド同期 / 状態';warning=l.state!=='active'||held.length>0;
   const status=l.state==='active'&&held.length?'同期中 · 一部保留':states[l.state];
   const reason=l.code==='LIMIT'?(linkLimits[l.limit]??'旧版で上限に達しました。再開すると現在の原因を確認できます。'):reasons[l.code];
   const lines=[
    `**${status}**${l.code==='READY'?'':` · ${reason}`}`,
    `元 <#${l.source}> → 先 <#${l.target}>`,
    `スレッド **${l.threadCount}/200** · 投稿 **${l.messageCount}/2000**`,
    `最終記録 <t:${Math.floor(l.at/1000)}:R>`,
   ];
   const checking=mirror.checking?.(l.id);
   if(checking)lines.push('差分を確認中です。「状態を更新」で結果を表示できます。');
   if(held.length){
    lines.push('',`**保留中のスレッド ${held.length}件**${pages>1?`（${s.heldPage+1}/${pages}ページ）`:''}`);
    for(const h of held.slice(s.heldPage*4,s.heldPage*4+4))lines.push(`[元の投稿を開く](https://discord.com/channels/${d.primary}/${h.channel}/${h.post}) · ${describePostLimit(h,l.imageIssues?.[h.post],l.imageDiagnostics?.[h.post])}`);
    if(!checking&&l.state==='active'&&held.some(h=>h.kind==='bytes'))lines.push('画像は「保留と最近の差分を確認」で圧縮を再試行できます。');
    else if(!checking)lines.push(l.state==='active'?'元の投稿を修正すると、そのスレッドの投稿を順に反映します。':'元の投稿を修正してから、同期を再開してください。');
   }
   if(l.operation)lines.push('',`結果確認待ち：${l.operation.kind} / ${l.operation.source}`,'「送信結果を探す」で確認してください。');
   description=lines.join('\n');
   const actions=l.state==='active'?[['catchup',held.length?'保留と最近の差分を確認':'最近の差分を確認'],['pause','一時停止']]:l.operation?[['repair','送信結果を探す']]:[['resume','再開して最近の差分を確認']];
   components=[row(new StringSelectMenuBuilder().setCustomId(`servers:${s.id}:${s.turn}:link-action`).setPlaceholder('同期の操作を選ぶ').addOptions(actions.map(([value,label])=>({value,label}))))];
   if(pages>1)components.push(row(button(s,'held-prev','前の4件').setDisabled(s.heldPage===0),button(s,'held-next','次の4件').setDisabled(s.heldPage+1===pages)));
   components.push(row(button(s,'refresh','状態を更新'),button(s,'home','サーバー連携へ')));
  }else{
   if(d.copies.length){description+='\n\n**構成コピーの記録**\n'+d.copies.map(c=>`${c.review?(c.review.step==='role-order'?'ロール順の拒否を確認済み':c.review.step==='reset-channel'?'必須チャンネル確認済み':c.review.step==='reset-automod'?'AutoMod結果確認済み':'準備確認済み'):states[c.state]} · ロール${Object.keys(c.roles).length-1} / チャンネル${Object.keys(c.channels).length} · ${reasons[c.code]}${c.operation?`\n結果確認待ち：${copyStepInfo(c.operation).label}${blockedChannelId(c)?` / ID ${blockedChannelId(c)}`:''}`:''}${c.lastFailure?`\n直近の停止：${copyStepLabel(c.lastFailure.step)} / ${c.lastFailure.code}`:''}\n完了を確認した操作：${c.completed===undefined?'前版のため不明':`${c.completed}件`}${c.staging?`\n退避チャンネルID（記録） ${c.staging}`:''}`).join('\n');}
   components=[row(new StringSelectMenuBuilder().setCustomId(`servers:${s.id}:${s.turn}:action`).setPlaceholder('サーバー連携の操作を選ぶ').addOptions(operations.map(([value,label,description])=>({value,label,description}))))];
   if(d.links.length){
    const active=d.links.filter(l=>l.state==='active').length,paused=d.links.filter(l=>l.state==='paused').length;
    const held=d.links.reduce((n,l)=>n+l.heldCount,0),uncertain=d.links.filter(l=>l.state==='paused'&&l.operation).length;
    warning=!!(paused||held);
    description+=`\n\n**スレッド同期**　同期中 ${active}件 · 一時停止 ${paused}件\n保留中のスレッド ${held}件${uncertain?` · 結果確認待ち ${uncertain}件`:''}`;
    if(warning)description+='\n要確認の連携を選択欄の先頭に表示しています。';
    components.push(row(new StringSelectMenuBuilder().setCustomId(`servers:${s.id}:${s.turn}:select`).setPlaceholder(`スレッド同期 ${d.links.length}件 / 状態・停止・再開`).addOptions(linkOptions(s,d))));
   }
   components.push(row(button(s,'refresh','状態を更新'),adminHomeButton()));
   if(!d.sub)description+=`\n\n[Botを招待する](https://discord.com/oauth2/authorize?client_id=${client.user.id}&scope=bot%20applications.commands&permissions=8)`;
  }
  if(note)description=`**${note}**\n\n${description}`;
  const message=payload(title,description,{components,state:warning?'warning':'normal'});if(fields.length)message.embeds[0].addFields(fields);return {...message,attachments:[]};
 }
 async function open(i){let ackAttempted=false;try{ackAttempted=!i.deferred&&!i.replied;await acknowledgePrivate(i);await access(i);for(const [id,s]of sessions)if(s.expires<=now()||s.owner===i.user.id&&!s.busy)sessions.delete(id);if([...sessions.values()].some(s=>s.owner===i.user.id&&s.busy))throw new NetworkPanelError('OPERATION_BUSY','前の処理が進行中です。');if(sessions.size>=40)throw new ServerNetworkError('管理画面が多いため少し待ってください。');const s={id:randomUUID().slice(0,12),owner:i.user.id,guild:i.guildId,channel:i.channelId,expires:now()+600000,turn:0,view:'home',busy:false};sessions.set(s.id,s);await i.editReply(screen(s));}catch(e){await failure(i,e,'open',undefined,false,ackAttempted);}}
 function modal(s,kind){const token=randomUUID().slice(0,12);s.form={kind,token};const m=new ModalBuilder().setCustomId(`servers:${s.id}:${s.turn}:form:${token}`).setTitle(kind==='bind'?'サブサーバーの登録':'スレッド同期の追加');for(const [id,label]of(kind==='bind'?[['target','サブサーバーID']]:[['source','メインの元チャンネルID'],['target','サブの同期先チャンネルID']]))m.addComponents(row(new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(TextInputStyle.Short).setMinLength(17).setMaxLength(20).setRequired(true)));return m;}
 async function failure(i,e,stage,s,locked=false,attempted=false){try{onDiagnostic(networkDiagnostic(stage,e));}catch{}if([10062,40060].includes(e?.code)||attempted&&!i.deferred&&!i.replied)return;
  let components=[row(adminHomeButton())],description=networkMessage(e);
  if(stage==='copy-preview'){description='構成の確認中に停止しました。コピーは開始していません。\n\n'+description;if(locked&&s&&sessions.get(s.id)===s&&s.owner===i.user.id&&s.guild===i.guildId&&s.channel===i.channelId&&s.expires>now()){s.view='home';delete s.plan;s.previewRetry=true;s.turn++;components=[row(button(s,'retry-copy','確認をやり直す',ButtonStyle.Primary),adminHomeButton())];}}
  if(stage==='copy-apply'&&locked&&s&&sessions.get(s.id)===s&&s.owner===i.user.id&&s.guild===i.guildId&&s.channel===i.channelId&&s.expires>now()){s.view='home';s.turn++;const roleOrder=s.guild===store.primary&&store.copyRecords().some(c=>c.owner===s.owner&&reviewableRoleOrder(c)),channel=s.guild===store.primary&&store.copyRecords().some(c=>c.owner===s.owner&&reviewableChannelFailure(c)),autoMod=s.guild===store.primary&&store.copyRecords().some(c=>c.owner===s.owner&&recoverableAutoMod(c));components=[row(button(s,roleOrder?'review-role-order':channel?'review-channel':autoMod?'automod-open':'refresh',roleOrder?'ロール順の停止を確認':channel?'50074の停止を確認':autoMod?'AutoModの結果を確認':'処理記録を確認',ButtonStyle.Primary),adminHomeButton())];description+=roleOrder?'\n\n「ロール順の停止を確認」で記録と現在の階層を照合できます。削除・並び替え・コピーは再実行しません。':channel?'\n\n「50074の停止を確認」で対象IDと記録を照合し、保持してコピーする新しい確認へ進めます。既存チャンネルの削除・変更はしません。':autoMod?'\n\n「AutoModの結果を確認」で対象ルールを照合できます。確認だけでは削除・コピーを再実行しません。':'\n\n「処理記録を確認」は状態の表示だけで、削除・コピーを再実行しません。';}
  const message={...payload('サーバー連携',description,{state:'error',components}),attachments:[]};if(i.deferred||i.replied)await i.editReply(message);else await i.reply({...message,flags:MessageFlags.Ephemeral});
 }
 async function handle(i){let s,locked=false,stage='interaction',ackAttempted=false,modalAttempted=false;try{
  const parts=i.customId?.split(':')??[];s=get(parts[1],i,parts[2]);let action=parts[3];if(action==='retry-copy'||action==='action'&&i.values?.length===1&&i.values[0]==='copy')stage='copy-preview';else if(['save-copy','replace','automod-resolve','automod-delete','automod-archive','automod-preserve'].includes(action))stage='copy-apply';
  // Show only a bound form before I/O; submission repeats all live checks before reading IDs.
  if(action==='action'&&['bind','link'].includes(i.values?.[0])&&i.values.length===1&&s.view==='home'&&!s.busy){if(!i.memberPermissions?.has(P.Administrator))throw new ServerNetworkError('管理者専用です。');if(i.values[0]==='bind'&&store.sub||i.values[0]==='link'&&!store.sub)throw new ServerNetworkError('現在の一覧から選び直してください。');modalAttempted=true;await i.showModal(modal(s,i.values[0]));return;}
  if(action==='save-copy'&&s.plan?.mode==='replace'&&s.view==='confirm-copy'&&!s.busy){if(!i.memberPermissions?.has(P.Administrator))throw new ServerNetworkError('管理者専用です。');const token=randomUUID().slice(0,12);s.form={kind:'replace',token};const m=new ModalBuilder().setCustomId(`servers:${s.id}:${s.turn}:replace:${token}`).setTitle('サブの既存構成を削除します').addComponents(row(new TextInputBuilder().setCustomId('target').setLabel('削除するサブサーバーIDを再入力').setStyle(TextInputStyle.Short).setMinLength(17).setMaxLength(20).setRequired(true)));modalAttempted=true;await i.showModal(m);return;}
  if(action==='automod-resolve'&&s.view==='automod-recovery'&&s.autoMod?.exists&&!s.autoMod.protected&&!s.busy){if(!i.memberPermissions?.has(P.Administrator))throw new ServerNetworkError('管理者専用です。');const token=randomUUID().slice(0,12);s.form={kind:'automod',token};const m=new ModalBuilder().setCustomId(`servers:${s.id}:${s.turn}:automod-delete:${token}`).setTitle('このAutoModルールを削除します').addComponents(row(new TextInputBuilder().setCustomId('target').setLabel('対象のサブサーバーIDを再入力').setStyle(TextInputStyle.Short).setMinLength(17).setMaxLength(20).setRequired(true)));modalAttempted=true;await i.showModal(m);return;}
  ackAttempted=!i.deferred&&!i.replied;await acknowledgePrivate(i);await access(i);get(s.id,i,parts[2]);if(action==='stop-copy'&&s.copying){copier.cancel();await i.editReply(payload('構成コピーの停止を受付','実行中の1件が終わり次第停止します。削除済みの構成は戻せず、作成済みの構成は残します。'));return;}if(s.busy)throw new NetworkPanelError('OPERATION_BUSY','前の処理が進行中です。');s.busy=true;locked=true;let note='';
  if(action==='form'){
   if(!i.isModalSubmit()||!s.form||!['bind','link'].includes(s.form.kind)||parts[4]!==s.form.token)throw new ServerNetworkError('フォームを開き直してください。');const kind=s.form.kind;delete s.form;const target=i.fields.getTextInputValue('target').trim();if(!snowflake(target))throw new ServerNetworkError('サーバー/チャンネルIDを17〜20桁の数字で入力してください。');
   if(kind==='bind'){if(store.sub)throw new ServerNetworkError('サブは登録済みです。');const pair=await authority(i.user.id,target);s.target=target;s.targetName=pair.target.name;s.view='confirm-bind';}
   else{if(!client.options.intents.has(GatewayIntentBits.MessageContent))throw new ServerNetworkError('Message Content Intentを有効化してBotを再起動してください。本文を読めない状態では同期を開始しません。');const source=i.fields.getTextInputValue('source').trim();if(!snowflake(source))throw new ServerNetworkError('元チャンネルIDを確認してください。');const pair=await authority(i.user.id);s.pair=await inspectMirror(pair.source,pair.target,source,target);s.view='confirm-link';}
  }else if(action==='save-bind'){
   if(s.view!=='confirm-bind')throw new ServerNetworkError('登録を確認してください。');await authority(i.user.id,s.target);await store.update(d=>{if(d.sub)throw new ServerNetworkError('サブは登録済みです。');d.sub=s.target;},async()=>{valid(s);await authority(i.user.id,s.target);valid(s);});await ensureRuntime(s.target);s.view='home';note='サブで同じメニューを使えるようになりました。';
  }else if(action==='action'&&i.values?.length===1&&i.values[0]==='activate'&&s.view==='home'){await ensureRuntime(store.sub);note='サブのメニューを有効化しました。';
  }else if((action==='action'&&i.values?.length===1&&i.values[0]==='copy'||action==='retry-copy'&&s.previewRetry)&&s.view==='home'){
   if(!store.sub)throw new ServerNetworkError('先にサブを登録してください。');if(i.guildId!==store.primary)throw new ServerNetworkError('削除してコピーする操作はメインサーバーから開いてください。');if(store.panelLinks().length)throw new ServerNetworkError('スレッド同期の設定があります。同期先を削除するコピーは開始できません。');if(copier.busy)throw new NetworkPanelError('OPERATION_BUSY','前の処理が進行中です。');delete s.plan;delete s.previewRetry;if(store.copyRecords().some(c=>!c.review)){s.view='home';note='前回のコピー記録があります。下の操作欄から結果を確認してください。削除・コピーは再実行していません。';}else{if(store.copyRecords().length>=10)throw new ServerNetworkError('コピー履歴10件の上限です。記録を確認してください。');const pair=await authority(i.user.id);s.plan=await inspectCopy(pair.source,pair.target,{mode:'replace',owner:s.owner,preserveChannels:preservedChannelIds(store.get())});s.view='confirm-copy';}
  }else if((action==='action'&&i.values?.length===1&&i.values[0]==='diagnose-copy'&&s.view==='home')||(action==='diagnose-copy'&&s.view==='copy-diagnostics')){
   s.copyDiagnosis=await copier.diagnose(s.owner,check(s,i));s.view='copy-diagnostics';
  }else if((action==='review-role-order'||action==='action'&&i.values?.length===1&&i.values[0]==='review-role-order')&&s.view==='home'){
   if(i.guildId!==store.primary)throw new ServerNetworkError('メインサーバーから記録を確認してください。');const c=store.copyRecords().find(c=>c.owner===s.owner&&reviewableRoleOrder(c));if(!c)throw new ServerNetworkError('確認できるロール順の50013記録がありません。');await copier.reviewRoleOrder(c.id,s.owner,check(s,i));note='ロール順の拒否と現在の階層を確認し、履歴に残しました。削除・並び替え・コピーは実行していません。「構成をコピー」で作成済み通常ロールも含む新しい削除範囲を確認してください。';
  }else if((action==='review-channel'||action==='action'&&i.values?.length===1&&i.values[0]==='review-channel')&&s.view==='home'){
   if(i.guildId!==store.primary)throw new ServerNetworkError('メインサーバーから記録を確認してください。');const c=store.copyRecords().find(c=>c.owner===s.owner&&reviewableChannelFailure(c));if(!c)throw new ServerNetworkError('確認できる50074の停止記録がありません。');await copier.reviewChannel(c.id,s.owner,check(s,i));note='50074の停止記録を確認し、履歴に残しました。チャンネルの削除・変更はしていません。「構成をコピー」で保持対象と新しい削除範囲を確認してください。';
  }else if(action==='action'&&i.values?.length===1&&i.values[0]==='review-copy'&&s.view==='home'){
   if(i.guildId!==store.primary)throw new ServerNetworkError('メインサーバーから記録を確認してください。');const c=store.copyRecords().find(c=>c.owner===s.owner&&reviewablePreparation(c));if(!c)throw new ServerNetworkError('確認できる準備記録がありません。結果不明の削除・作成は再実行しません。');await copier.reviewPreparation(c.id,s.owner,check(s,i));note='空の準備状態を確認しました。Discordの構成は変更していません。「構成をコピー」から新しい削除内容を確認してください。';
  }else if((action==='automod-open'||action==='action'&&i.values?.length===1&&i.values[0]==='automod-recovery')&&s.view==='home'){
   if(i.guildId!==store.primary)throw new ServerNetworkError('メインサーバーから記録を確認してください。');const c=store.copyRecords().find(c=>c.owner===s.owner&&recoverableAutoMod(c));if(!c)throw new ServerNetworkError('確認できるAutoMod削除の記録がありません。');s.autoMod=await copier.inspectAutoMod(c.id,s.owner,check(s,i));s.view='automod-recovery';
  }else if(action==='automod-recheck'){
   if(i.guildId!==store.primary||s.view!=='automod-recovery'||!s.autoMod)throw new ServerNetworkError('AutoModの結果を確認し直してください。');delete s.form;s.autoMod=await copier.inspectAutoMod(s.autoMod.id,s.owner,check(s,i));note='Discordの最新一覧を確認しました。削除・コピーは実行していません。';
  }else if(action==='automod-delete'||action==='automod-archive'||action==='automod-preserve'){
   if(i.guildId!==store.primary||s.view!=='automod-recovery'||!s.autoMod)throw new ServerNetworkError('AutoModの結果を確認し直してください。');let confirm=s.autoMod.target;if(action==='automod-delete'){if(!s.autoMod.exists||s.autoMod.protected||!i.isModalSubmit()||s.form?.kind!=='automod'||parts[4]!==s.form.token)throw new ServerNetworkError('削除の確認を開き直してください。');delete s.form;confirm=i.fields.getTextInputValue('target').trim();}else if(action==='automod-preserve'){if(!s.autoMod.protected||!s.autoMod.exists)throw new ServerNetworkError('保護ルールの状態を確認し直してください。');}else if(s.autoMod.exists)throw new ServerNetworkError('ルールがまだ存在するため、削除の確認が必要です。');const preserved=s.autoMod.protected;await copier.resolveAutoMod(s.autoMod,s.owner,confirm,check(s,i));delete s.autoMod;s.view='home';note=preserved?'削除できない標準ルールを確認し、旧記録を履歴に残しました。「構成をコピー」で設定コピーを確認してください。':'対象AutoModの削除済みを確認し、記録を履歴に残しました。「構成をコピー」から新しい削除内容を確認してください。';
  }else if(action==='save-copy'||action==='replace'){
   if(s.plan?.mode==='replace'){if(action!=='replace'||!i.isModalSubmit()||s.form?.kind!=='replace'||parts[4]!==s.form.token)throw new ServerNetworkError('削除の確認を開き直してください。');delete s.form;if(i.fields.getTextInputValue('target').trim()!==store.sub||i.guildId!==store.primary)throw new ServerNetworkError('削除対象のサブサーバーIDが一致しません。構成を確認し直してください。');const pair=await authority(s.owner);await networkRead('sub-guild',()=>pair.target.fetch());if(pair.target.ownerId!==s.owner)throw new ServerNetworkError('サブサーバーの所有者を確認してください。');}
   if(s.view!=='confirm-copy'||!s.plan)throw new ServerNetworkError('プレビューを作り直してください。');s.view='home';s.expires=now()+3600000;s.turn++;s.copying=true;let lastProgress=now();const progress=c=>payload(s.plan?.mode==='replace'?'削除して再構築中':'構成をコピー中',`ロール対応 **${Object.keys(c?.roles??{}).length}** · チャンネル **${Object.keys(c?.channels??{}).length}**\n絵文字 **${Object.keys(c?.emojis??{}).length}** · スタンプ **${Object.keys(c?.stickers??{}).length}** · サウンド **${Object.keys(c?.sounds??{}).length}**\n\n削除・作成を1件ずつ記録します。削除済みは元に戻せません。結果不明時は自動再実行しません。`,{components:[row(button(s,'stop-copy','コピーを停止',ButtonStyle.Danger))]});try{await networkWrite('response',()=>i.editReply(progress()));await copier.run(s.plan,s.owner,check(s,i),async c=>{if(now()-lastProgress<3000)return;lastProgress=now();await i.editReply(progress(c));});}finally{s.copying=false;}delete s.plan;note='構成コピーが完了しました。サブで権限・タグ・オンボーディングをご確認ください。';
  }else if(action==='save-link'){
   if(copier.busy)throw new ServerNetworkError('構成コピー中はスレッド同期を追加できません。');
   if(s.view!=='confirm-link'||!s.pair)throw new ServerNetworkError('公開範囲を確認してください。');const pair=await authority(i.user.id),current=await inspectMirror(pair.source,pair.target,s.pair.source.id,s.pair.target.id);if(JSON.stringify(current.tags)!==JSON.stringify(s.pair.tags))throw new ServerNetworkError('タグが変わりました。確認し直してください。');const id=randomUUID();await store.update(d=>{if(d.links.length>=8||d.links.some(l=>l.source===current.source.id||l.target===current.target.id))throw new ServerNetworkError('元または先のチャンネルは登録済み、または連携8件の上限です。');d.links.push({id,owner:s.owner,source:current.source.id,target:current.target.id,tags:current.tags,threads:{},messages:{},messageThreads:{},state:'active',code:'READY',revision:0,operation:null,at:now()});},async()=>{await check(s,i)();if(copier.busy)throw new ServerNetworkError('構成コピー中はスレッド同期を追加できません。');});s.selected=id;s.view='link';void mirror.catchup(id).catch(()=>{});note='同期を開始しました。最近の投稿を順に確認しています。';
  }else if(action==='select'&&s.view==='home'&&i.values?.length===1&&store.panelLinks().some(l=>l.id===i.values[0])){s.selected=i.values[0];s.heldPage=0;s.view='link';}
  else if(s.view==='link'&&['held-prev','held-next'].includes(action)){s.heldPage+=(action==='held-next'?1:-1);}
  else if(action==='link-action'&&s.view==='link'&&i.values?.length===1){const l=store.panelLinks().find(l=>l.id===s.selected),a=i.values[0];if(!l)throw new ServerNetworkError('連携を選び直してください。');if(a==='pause'&&l.state==='active')await mirror.pause(l.id);else if(a==='catchup'&&l.state==='active'){void mirror.catchup(l.id).catch(()=>{});if(!mirror.checking?.(l.id))note='最近の差分を順に確認します。';}else if(a==='resume'&&l.state==='paused'&&!l.operation){await mirror.resume(l.id,{background:true,check:check(s,i)});note='同期を再開しました。「状態を更新」で差分の確認結果を表示します。';}else if(a==='repair'&&l.operation)await mirror.repair(l.id);else throw new NetworkPanelError('ACTION_UNAVAILABLE','最新の状態から操作を選び直してください。');}
  else if(action==='home'){s.view='home';delete s.plan;delete s.pair;delete s.form;delete s.autoMod;delete s.copyDiagnosis;}else if(action!=='refresh')throw new NetworkPanelError('ACTION_UNAVAILABLE','現在の画面から操作を選び直してください。');
  await check(s,i)();s.turn++;await i.editReply(screen(s,note));
 }catch(e){await failure(i,e,stage,s,locked,ackAttempted||modalAttempted);}finally{if(locked)s.busy=false;}}
 return {open,handle,sessions};
}
