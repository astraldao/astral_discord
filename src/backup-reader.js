import {actionPicker,selectedAction} from './compact-controls.js';
import {ActionRowBuilder,ButtonBuilder,ButtonStyle,ChannelType,PermissionFlagsBits as P,MessageFlags,StringSelectMenuBuilder} from 'discord.js';
import {randomUUID} from 'node:crypto';
import {freeStartStats,recordFreeStart,freeStartLine,gapStats,gapLine} from './backup-timing.js';
import {backupText,backupTextModes} from './backup-text.js';
import {createPersistentVoice} from './persistent-voice.js';
import {connectBackupAudio} from './backup-audio.js';
import {streamBackupSpeech} from './backup-playback.js';
import {prepareBackupSpeech} from './backup-prefetch.js';
import {createBackupAccess} from './backup-access.js';
import {createBackupClips} from './backup-clips.js';
import {backupFaultMessage,backupFault,backupFailure,backupFailureSummary} from './backup-fault.js';
import {themed,menuHomeButton} from './ui.js';
const {payload}=themed('voice');
const guide=()=>new ButtonBuilder().setLabel('使い方').setStyle(ButtonStyle.Link).setURL('https://github.com/astraldao/astral_discord/blob/main/docs/BACKUP_VOICE.md');
const button=(action,label,style=ButtonStyle.Secondary)=>new ButtonBuilder().setCustomId(`read:${action}`).setLabel(label).setStyle(style);
class ReaderError extends Error{}
const refresh=()=>button('status','状態を更新');
export const readerActions=s=>[
  {value:'status',label:'状態を更新・操作画面へ',description:'現在の読み上げ状態を取得する'},
  {value:'details',label:'処理状況・内訳',description:'開始待ちと累計・読み飛ばしを確認する'},
  ...(s.ready?[s.buffered?{value:'fast',label:'すぐ再生に戻す',description:'次の投稿から、冒頭の音声ができたら再生を開始'}:
    {value:'smooth',label:'なめらか再生に切り替え',description:'次の投稿から、全文の合成を待って途中の音切れを軽減'}]:[]),
  ...(s.ready&&s.queue.length?[{value:'clear',label:'待機分を消去…',description:'現在の音声を残して、次の画面で確認する'}]:[]),
];
function readingDetails(m){
  const p=m.lastParts,free=freeStartStats(m);
  const lines=[`再生開始 ${m.started}件 · 300ms超過 ${m.overBudget}件`,freeStartLine(free),
    m.dropped||m.cleared?`読み飛ばし ${m.dropped}件 · 手動消去 ${m.cleared??0}件`:''];
  if(!p)lines.push('\n内訳：まだ再生開始の記録がありません。');
  else{
    const parts=[['順番待ち',p.queuedMs],['権限確認',p.accessMs],['先頭合成',p.firstAudioMs],['再生準備',p.playerMs]];
    if(p.buffered)parts.push(['全文の合成',p.bufferMs]);
    const longest=parts.reduce((a,b)=>a[1]>=b[1]?a:b);
    lines.push(`\n**内訳：${m.lastMs}ms**${m.lastMs>300?` · 最長は${longest[0]}`:''}`,
      `順番待ち ${p.queuedMs}ms · 権限確認 ${p.accessMs}ms`,
      `${p.buffered?'音声読込':'先頭合成'} ${p.firstAudioMs}ms · 再生準備 ${p.playerMs}ms`,
      p.buffered?`全文の合成待ち ${p.bufferMs}ms · なめらか再生`:'権限確認と合成は並行します。',gapLine(gapStats(m)),
      `\n先読み ${p.prefetched?'使用':'なし'} · 累計 ${m.prefetched??0}件`,
      `同じ短文の再利用 ${p.reused?'使用':'なし'} · 累計 ${m.reused??0}件`);
  }
  if(!m.lastParts?.buffered&&m.lastGapMs>=120)lines.push('途切れるときは操作欄の「なめらか再生」をお試しください。');
  lines.push('\n受信から再生開始までを計測。停止・再起動でリセットします。');
  return '\n\n'+lines.filter(Boolean).join('\n');
}
export function backupReaderScreen(s,enabled,{details=false,failure,note=''}={}){
  if(!enabled)return payload('バックアップ読み上げ','**まだ有効になっていません**\n管理者に読み上げの有効化を依頼してください。設定手順は下のリンクから確認できます。',{state:'warning',components:[new ActionRowBuilder().addComponents(refresh(),guide(),menuHomeButton())]});
  if(!s)return payload('バックアップ読み上げ',`${failure?`${backupFailureSummary(failure)}\n\n`:''}**停止中**\n1. 聞きたいVCに参加する\n2. このチャンネルで読み方を選んで開始する\n\n**そのまま**　投稿の本文を読みます。\n**チャット向け**　リンク・コード・伏せ字などを短く読みます。\n\n開始後の投稿を、本文50文字＋「以下略」で順番に読みます。`,{state:failure?'warning':'normal',components:[new ActionRowBuilder().addComponents(button('start','そのまま開始',ButtonStyle.Primary),button('start-chat','チャット向けで開始')),new ActionRowBuilder().addComponents(refresh(),guide(),menuHomeButton())]});
  const m=s.metrics;
  const phase=!s.ready?'接続と音声を準備しています':s.paused?(s.currentJob?'現在の文章の後で一時停止します':'一時停止中'):s.phase==='playing'?'読み上げ中':s.phase==='processing'?s.currentJob?.buffered?'全文の音声を準備しています':'次の音声を準備しています':'投稿を待っています';
  const pressure=s.queue.length>=8?'\n⚠ 待機が満杯です。新しい投稿は読み飛ばされます。一時停止中なら再開し、不要な待機分は操作欄から消去できます。':s.queue.length>=6?'\n待機が増えています。投稿を少し待つか、不要な待機分を操作欄から確認してください。':'';
  const warning=`${pressure}${m.dropped?`\n⚠ 待ち行列の上限で ${m.dropped}件を読み飛ばしています。「処理状況・内訳」で確認できます。`:''}`;
  const intent=s.clearIntent,revision=s.controlRevision??0,mode=s.mode??'raw';
  const picker=actionPicker(`read:actions:${s.id}:${revision}`,readerActions(s),'状態・内訳・再生方法・待機分');
  const stop=button(`stop:${s.id}`,'読み上げを停止',ButtonStyle.Danger);
  const queue=`**待ち** ${s.queue.length}件 / 8件`;
  if(intent){
    const count=intent.ids.length;
    const body=`**確認時に待っていた ${count}件を消去しますか？**\n今の文章は最後まで読みます。再生に進んだ文章と、確認後の新しい投稿は残します。\n\n**${phase}**\n${queue}${warning}\n30秒以内に確定してください。`;
    return payload('待機分を消去',`${body}\n\nVOICEVOX:ずんだもん`,{state:'warning',components:[
      new ActionRowBuilder().addComponents(button(`confirm-clear:${s.id}:${revision}`,'確認分を消去',ButtonStyle.Danger),button(`cancel-clear:${s.id}:${revision}`,'消去せず戻る')),
      picker,new ActionRowBuilder().addComponents(stop,menuHomeButton()),
    ]});
  }
  if(details){
    const body=`**${phase}** · ${queue}${pressure}${readingDetails(m)}`;
    return payload('読み上げ / 処理状況',`${body}\n\nVOICEVOX:ずんだもん`,{components:[
      picker,new ActionRowBuilder().addComponents(button('status','操作に戻る'),stop.setLabel('停止'),menuHomeButton()),
    ]});
  }
  const hint=s.paused?'新しい投稿は最大8件まで待機します。再開すると投稿順に続けます。':
    s.ready?`${mode==='chat'?'整形後の本文':'本文'}50文字まで・超えた分は「以下略」。投稿順に最後まで読みます。`:'準備完了後の新しい投稿から読みます。準備中も停止できます。';
  const status=`**${phase}**\n読む場所 <#${s.textId}>\n聞く場所 ${s.voiceId?`<#${s.voiceId}>`:'確認中'}`;
  const options=`**読み方** ${backupTextModes[mode]} · ${s.buffered?'なめらか再生':'すぐ再生'}`;
  const wait=`${queue} · **直近の開始待ち** ${m.lastMs===null?'未計測':`${m.lastMs}ms`}`;
  return payload('バックアップ読み上げ',`${note?`${note}\n\n`:''}${status}\n\n${wait}\n${options}\n${hint}${warning}\n\nVOICEVOX:ずんだもん`,{components:[
    new ActionRowBuilder().addComponents(button(`${s.paused?'resume':'pause'}:${s.id}:${revision}`,s.paused?'読み上げを再開':'一時停止',s.paused?ButtonStyle.Primary:ButtonStyle.Secondary).setDisabled(!s.ready),stop),
    new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`read:mode:${s.id}:${revision}`).setPlaceholder('読み方を選ぶ').setDisabled(!s.ready).addOptions(Object.entries(backupTextModes).map(([value,label])=>({value,label,description:value==='raw'?'本文をそのまま読みます':'リンク・コード・伏せ字・絵文字を短く整形',default:mode===value})))),
    picker,new ActionRowBuilder().addComponents(guide(),menuHomeButton()),
  ]});
}
export function createBackupReader({guild,enabled=false,worker=createPersistentVoice,speaker=connectBackupAudio,voiceBusy=()=>false,volume=()=>30,activity=()=>()=>{},now=()=>performance.now(),resolveTargets,authorize,canControl,prefetch=true,onDiagnostic=()=>{}}={}){
  let session=null,running=null,lastFailure=null;
  const targets=resolveTargets??(async i=>{
    const [member,text,bot]=await Promise.all([guild.members.fetch({user:i.user.id,force:true}),guild.channels.fetch(i.channelId,{force:true}),guild.members.fetchMe({force:true})]);
    const voice=member.voice.channel;
    if(!voice||voice.type!==ChannelType.GuildVoice)throw new ReaderError('先に通常のVCへ参加してください。');
    if(![ChannelType.GuildText,ChannelType.GuildAnnouncement,ChannelType.GuildVoice].includes(text?.type)||!text.permissionsFor(member)?.has(P.ViewChannel)||!text.permissionsFor(bot)?.has([P.ViewChannel,P.SendMessages,P.EmbedLinks]))throw new ReaderError('テキストチャンネルの閲覧・送信・埋め込み権限を確認してください。');
    if(!voice.permissionsFor(member)?.has(P.ViewChannel)||!voice.permissionsFor(bot)?.has([P.ViewChannel,P.Connect,P.Speak])||bot.voice.serverMute)throw new ReaderError('VCの閲覧・接続・発言権限とサーバーミュートを確認してください。');
    return {text,voice};
  });
  const access=authorize??createBackupAccess(guild,now);
  const control=canControl??(async(i,s,{stop=false}={})=>{
    const member=await guild.members.fetch({user:i.user.id,force:true});
    if(i.user.id!==s.owner&&!member.permissions.has(P.Administrator))throw new ReaderError('開始した本人か管理者が操作してください。');
    if(stop)return; // Cleanup must remain possible after the source channel disappears.
    const text=await guild.channels.fetch(s.textId,{force:true});
    if(!text?.permissionsFor(member)?.has(P.ViewChannel))throw new ReaderError('元のテキストチャンネルを閲覧できません。停止は /menu の「操作」で「読み上げを停止」を使ってください。');
  });
  async function stop(reason='読み上げを停止しました。'){
    const s=session;if(!s)return;session=null;s.abort.abort();s.currentJob?.clip?.dispose?.();s.currentJob?.prepared?.dispose();for(const job of s.queue){job.clip?.dispose?.();job.prepared?.dispose();}s.queue.length=0;s.voice?.close();s.synth?.close();
    if(s.notice)await s.notice.edit(payload('バックアップ読み上げ',`${reason}\n再開するときは、聞きたいVCに参加してから読み方を選んでください。\nVOICEVOX:ずんだもん`,{components:[new ActionRowBuilder().addComponents(button('start','そのまま開始'),button('start-chat','チャット向けで開始'),guide())]})).catch(()=>{});
  }
  async function failed(s,error,code='PLAYBACK'){
    if(session!==s||s.abort.signal.aborted)return;
    lastFailure=backupFailure(backupFault(error,code));
    try{onDiagnostic(structuredClone(lastFailure));}catch{}
    await stop(backupFailureSummary(lastFailure));
  }
  function alive(s){s.abort.signal.throwIfAborted();if(session!==s)throw new ReaderError('読み上げは停止しています。');}
  // Coalesce bursts of voice/role events, but repeat the lookup if anything
  // changed during it. No event result substitutes for the per-post check.
  function recheck(s){
    if(s.checking){s.changed=true;return s.checking;}
    s.checking=(async()=>{
      try{
        const release=s.voice?.hold?.();
        do{s.changed=false;await access(s);}while(s.changed&&session===s);
        if(session===s&&!s.abort.signal.aborted)release?.();
      }catch(error){await failed(s,error,'ACCESS');}
      finally{s.checking=null;}
    })();
    return s.checking;
  }
  function sameSession(s){if(session!==s)throw new ReaderError('読み上げの状態が変わりました。「状態を更新」から開き直してください。');}
  function advance(s){delete s.clearIntent;s.controlRevision++;}
  function prepareJob(s,job,leadMs=0){
    const clip=s.clips.prepare(job.text);job.clip=clip;
    job.audioMs=0;
    let started=false,release;const slot={done:new Promise(resolve=>release=resolve)};s.generating=slot;
    const cancelled=()=>release();s.abort.signal.addEventListener('abort',cancelled,{once:true});
    const finish=()=>{
      s.abort.signal.removeEventListener('abort',cancelled);if(s.generating!==slot)return;s.generating=null;release();
      if(s.synthesisFailure&&!s.currentJob)void failed(s,s.synthesisFailure,'SYNTHESIS').catch(()=>{});
      else prepareNext(s);
    };
    job.prepared=prepareBackupSpeech({text:job.text,signal:s.abort.signal,synth:{async stream(text,signal,onChunk){
      started=true;
      const receive=wav=>{
        if(job.discarded)return;
        onChunk(wav);clip.append?.(wav);
        const ms=Math.max(0,(wav.length-44)/192);
        job.audioMs+=ms;
        if(job.playUntil!==undefined)job.playUntil=Math.max(now(),job.playUntil)+ms;
      };
      try{
        if(clip.replay){job.reused=true;for(const wav of clip.replay)receive(wav);}
        else{
          await s.synth.stream(text,signal,receive,job.buffered?{buffered:true}:{leadMs});
          if(!job.discarded)clip.complete();
        }
      }
      catch(error){if(job.discarded)s.synthesisFailure=error;throw error;}
      finally{finish();}
    }}});
    // dispose before the scheduled stream call must also release its reserved slot.
    job.prepared.done.catch(()=>{}).finally(()=>{if(!started)finish();});
  }
  function prepareNext(s){
    if(!prefetch||s.paused||s.generating||s.synthesisFailure||session!==s||s.phase!=='playing'||!s.queue.length||s.queue[0].prepared)return;
    // Only give the renderer time already covered by PCM from the current post.
    const leadMs=Math.max(0,Math.min(2000,Math.floor((s.currentJob?.playUntil??0)-now())));
    const job=s.queue[0];prepareJob(s,job,leadMs);job.prefetched=true;
  }
  async function drain(s){
    while(session===s&&!s.paused&&s.queue.length){const job=s.queue.shift(),finish=activity();
      try{
        alive(s);s.currentJob=job;s.phase='processing';const queuedMs=Math.round(now()-job.received);
        if(!job.prepared){if(s.generating)await s.generating.done;alive(s);if(s.synthesisFailure)throw s.synthesisFailure;prepareJob(s,job);}
        let bufferMs=0;
        if(job.buffered){
          const start=now();
          try{await job.prepared.done;}catch(error){throw backupFault(error,'SYNTHESIS');}
          alive(s);bufferMs=Math.round(now()-start);
        }
        const gap=await streamBackupSpeech({text:job.text,signal:s.abort.signal,synth:{stream:(_text,_signal,onChunk)=>job.prepared.consume(onChunk)},voice:s.voice,authorize:async()=>{await access(s);alive(s);},pendingAccess:()=>s.checking,volume,now,onStart:parts=>{
          alive(s);s.phase='playing';job.playUntil=now()+job.audioMs;job.clip.playing?.();
          if(job.reused)s.metrics.reused++;
          const ms=Math.round(now()-job.received);s.metrics.started++;s.metrics.lastMs=ms;
          if(job.free&&!job.buffered)recordFreeStart(s.metrics,ms);
          s.metrics.lastParts={queuedMs,...parts,...(job.buffered?{buffered:true,bufferMs}:{}),prefetched:!!job.prefetched,reused:!!job.reused};if(job.prefetched)s.metrics.prefetched++;if(ms>300)s.metrics.overBudget++;prepareNext(s);
        }});
        if(Number.isSafeInteger(gap))s.metrics.lastGapMs=gap;else delete s.metrics.lastGapMs;
      }catch(error){await failed(s,error);}
      finally{job.clip?.dispose?.();job.prepared?.dispose();if(s.currentJob===job)s.currentJob=null;if(session===s)s.phase='waiting';finish();}
      // A discarded prefetch can fail while the current sentence is playing.
      // Finish that sentence, then stop even if no waiting post will enter the loop.
      if(session===s&&s.synthesisFailure){await failed(s,s.synthesisFailure,'SYNTHESIS');break;}
    }
  }
  const kick=s=>{if(running||s.paused)return;running=drain(s).finally(()=>{running=null;if(session?.queue.length&&!session.paused)kick(session);});};
  async function error(i,e){const m=payload('バックアップ読み上げ',e instanceof ReaderError?e.message:backupFaultMessage(e)??'操作を完了できませんでした。VCへの参加とBotの権限を確認し、状態を更新してください。',{state:'error',components:[new ActionRowBuilder().addComponents(refresh(),guide(),menuHomeButton())]});if(i.deferred||i.replied)await i.editReply(m);else await i.reply({...m,flags:MessageFlags.Ephemeral});}
  return {get active(){return session!==null;},get state(){return session;},get lastFailure(){return lastFailure?structuredClone(lastFailure):null;},idle:()=>running??Promise.resolve(),close:()=>stop(),
    async handle(i,requestedAction){try{
      if(requestedAction!==undefined&&!['status','stop'].includes(requestedAction))throw new ReaderError('読み上げ操作を確認してください。');
      const click=requestedAction?null:i.customId?.match(/^read:(start|start-chat|stop|status|details|pause|resume|mode|clear|confirm-clear|cancel-clear|actions)(?::([a-f0-9]{12}))?(?::(\d+))?$/);
      const revisionActions=['pause','resume','mode','clear','confirm-clear','cancel-clear','actions','smooth','fast'];
      if(!i.deferred&&!i.replied){
        if(click&&i.message?.flags?.has(MessageFlags.Ephemeral))await i.deferUpdate();
        else await i.deferReply({flags:MessageFlags.Ephemeral});
      }
      if(i.customId&&!requestedAction&&(!click||(['start','start-chat','status'].includes(click[1])?!!click[2]:!click[2]||click[2]!==session?.id)))throw new ReaderError('この画面は終了しています。「状態を更新」から開き直してください。');
      if(click&&(revisionActions.includes(click[1])?click[3]!==String(session?.controlRevision):click[3]!==undefined))throw new ReaderError('この画面は更新されています。「状態を更新」から開き直してください。');
      let action=requestedAction??(click?click[1]:i.options.getSubcommand());
      if(action==='actions'){action=selectedAction(i.values,readerActions(session));if(!action)throw new ReaderError('この画面の操作一覧から選び直してください。');}
      if(action==='stop'){if(session){const current=session;await control(i,current,{stop:true});sameSession(current);await stop();}await i.editReply(backupReaderScreen(null,enabled));return;}
      if(revisionActions.includes(action)){
        const current=session;if(!current)throw new ReaderError('読み上げは停止しています。');
        await control(i,current);sameSession(current);
        if(click?.[3]!==String(current.controlRevision))throw new ReaderError('この画面は更新されています。「状態を更新」から開き直してください。');
        if(!current.ready)throw new ReaderError('接続と音声の準備が終わってから操作してください。');
        let note='';
        if(action==='pause'||action==='resume'){
          current.paused=action==='pause';advance(current);if(!current.paused){kick(current);prepareNext(current);}
        }else if(action==='smooth'||action==='fast'){
          if(click?.[1]!=='actions'||current.buffered===(action==='smooth'))throw new ReaderError('現在の再生方法を確認してください。');
          current.buffered=action==='smooth';advance(current);
          note=current.buffered?'✓ 次の投稿から、全文を準備して再生します。開始までの待ち時間は長くなります。':'✓ 次の投稿から、冒頭の音声ができたら再生します。';
        }else if(action==='mode'){
          if(i.values?.length!==1||!Object.hasOwn(backupTextModes,i.values[0]))throw new ReaderError('読み上げモードを選び直してください。');
          if(current.mode!==i.values[0]){current.mode=i.values[0];advance(current);}
          note='✓ 読み方を選びました。変更は新しい投稿から適用し、待機中の本文は変えません。';
        }else if(action==='clear'){
          if(!current.queue.length)throw new ReaderError('消去する待機分はありません。');
          advance(current);current.clearIntent={ids:current.queue.map(job=>job.id),expires:now()+30000};
        }else if(action==='confirm-clear'){
          const intent=current.clearIntent;
          if(!intent||intent.expires<=now()){advance(current);throw new ReaderError('消去の確認が期限切れです。もう一度「待機分を消去」から確認してください。');}
          const ids=new Set(intent.ids),removed=current.queue.filter(job=>ids.has(job.id));current.queue=current.queue.filter(job=>!ids.has(job.id));
          for(const job of removed){job.discarded=true;job.clip?.dispose?.();job.prepared?.dispose();}
          current.metrics.cleared+=removed.length;advance(current);note=`✓ 確認時の待機分を ${removed.length}件消去しました。今の文章と確認後の新しい投稿は残しています。`;
          kick(current);prepareNext(current);
        }else{advance(current);note='✓ 待機分の消去を取り消しました。';}
        await i.editReply(backupReaderScreen(current,enabled,{note}));return;
      }
      if(action==='status'||action==='details'){const current=session;if(current){await control(i,current);sameSession(current);if(current.clearIntent&&(action==='details'||current.clearIntent.expires<=now()))advance(current);}await i.editReply(backupReaderScreen(current,enabled,{details:action==='details',failure:lastFailure}));return;}
      if(action!=='start'&&action!=='start-chat')throw new ReaderError('読み上げ操作を確認してください。');
      if(!enabled){await i.editReply(backupReaderScreen(null,false));return;}
      if(session){const current=session;await control(i,current);sameSession(current);if(current.textId!==i.channelId)throw new ReaderError('別のテキストチャンネルで読み上げ中です。/menu の「操作」で「読み上げを停止」を選んでから開始してください。');await i.editReply(backupReaderScreen(current,true));return;}
      if(voiceBusy())throw new ReaderError('別の音声処理・速度測定が進行中です。終了後に開始してください。');
      // Reserve before any asynchronous lookup so another start cannot race a voice join.
      const s={id:randomUUID().replaceAll('-','').slice(0,12),owner:i.user.id,textId:i.channelId,voiceId:null,phase:'preparing',ready:false,paused:false,buffered:false,mode:action==='start-chat'?'chat':'raw',controlRevision:0,nextJob:0,abort:new AbortController(),queue:[],metrics:{started:0,prefetched:0,reused:0,lastMs:null,lastParts:null,overBudget:0,dropped:0,cleared:0}};session=s;
      try{
        const {text,voice}=await targets(i);alive(s);s.voiceId=voice.id;
        await access(s);alive(s);await i.editReply(backupReaderScreen(s,true));
        s.clips=createBackupClips(s.abort.signal,{now});s.synth=worker();
        const connecting=Promise.resolve().then(()=>speaker(voice,s.abort.signal,{onFault:error=>failed(s,error,'CONNECTION')})).then(v=>{if(session!==s){v.close();throw new ReaderError('開始を取り消しました。');}s.voice=v;return v;});
        await Promise.all([s.synth.ready,connecting]);await access(s);alive(s);
        s.notice=await text.send(payload('バックアップ読み上げ',`このチャンネルの新しいテキストを <#${s.voiceId}> へ読み上げます。\n開始時の読み方 **${backupTextModes[s.mode]}** · 本文50文字＋「以下略」、投稿順に再生。停止は /menu の「操作」で「読み上げを停止」。\nVOICEVOX:ずんだもん`));
        alive(s);lastFailure=null;s.ready=true;s.phase='waiting';
        // The public notice and authorized connection are already live.
        // An expired private status must not tear them down or attempt another post.
        try{await i.editReply(backupReaderScreen(s,true));}
        catch{console.warn('読み上げの非公開表示を更新できませんでした。状態を開き直してください。');}
      }catch(e){if(session===s)await stop();else if(s.notice)await s.notice.edit(payload('バックアップ読み上げ','開始を取り消しました。\nVOICEVOX:ずんだもん')).catch(()=>{});throw e;}
    }catch(e){await error(i,e);}},
    onMessage(message){
      const s=session;if(!s?.ready||message.guildId!==guild.id||message.channelId!==s.textId||message.partial||!message.author||message.author.bot||message.webhookId||message.system)return;
      const received=now();
      const text=backupText(message.cleanContent??message.content,{mode:s.mode});if(!text)return;
      if(s.queue.length>=8){s.metrics.dropped++;return;}
      s.queue.push({id:++s.nextJob,text,received,buffered:s.buffered,free:!s.currentJob&&!s.queue.length&&!s.paused&&!s.generating});kick(s);prepareNext(s);
    },async onVoiceChange(before,after){
      const s=session;if(!s||after.guild.id!==guild.id)return;
      if(after.id===s.owner&&after.channelId!==s.voiceId){await stop('開始した人がVCを移動・退出したため停止しました。');return;}
      if(after.id===guild.members?.me?.id&&(after.channelId!==s.voiceId||after.serverMute)){await failed(s,null,'CONNECTION');return;}
      if(before.channelId===after.channelId)return;
      if(before.channelId===s.voiceId||after.channelId===s.voiceId)await recheck(s);
    },async onChannelDelete(channel){
      const s=session;if(s&&(channel.guildId??channel.guild?.id)===guild.id&&[s.textId,s.voiceId].includes(channel.id))await stop('読み上げ元または接続先のチャンネルが削除されたため停止しました。');
    },async revalidate(change){
      const s=session;if(!s?.ready)return;
      if(change?.channel&&change.channel.type!==ChannelType.GuildCategory&&
        change.channel.id!==s.textId&&change.channel.id!==s.voiceId)return;
      if(change?.member&&guild.voiceStates?.cache&&change.member.id!==s.owner&&
        change.member.id!==guild.members?.me?.id&&guild.voiceStates.cache.get(change.member.id)?.channelId!==s.voiceId)return;
      await recheck(s);
    },
  };
}
