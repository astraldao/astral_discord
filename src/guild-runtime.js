import {entryAffected} from './admin-settings.js';
import {createPanelStartup} from './startup.js';
import {createInteractionTiming} from './interaction-timing.js';
import {suggestCommand} from './command-search.js';
import {ShortcutStore} from './shortcuts.js';
import {ScheduleError} from './schedule-errors.js';
import {SharedBotResourceError} from './shared-bot-resources.js';
import {globalNetworkAdmin} from './server-network-access.js';
import {createChatDice,configureDiceContent} from './chat-dice.js';
import {createBenchmarkController} from './voice-benchmark-ui.js';
import {createRestartController} from './restart-ui.js';
import {createRuntimeEnvController} from './runtime-env-ui.js';
import {createBackupReader} from './backup-reader.js';
import {createImageWorkshop} from './image-workshop-ui.js';
import {createBannerController} from './banner-ui.js';
import {createMainMenu} from './main-menu.js';
import {lobbyEntryGuide,availableDestinations,destinationScreen,reservationScreen,EntryError} from './vc-entry-ui.js';
import {createVersionController} from './version-ui.js';
import {createUpdateCapacity} from './update-capacity.js';
import {GatewayIntentBits, PermissionFlagsBits as P, ActionRowBuilder,
  MessageFlags, RESTJSONErrorCodes as DiscordError} from 'discord.js';
import {entryProgress,entryCountdown,secondsLeft} from './entry-progress.js';
import {updateBusy} from './update-lifecycle.js';
import {canEnter} from './queue.js';
import {connectSpeech} from './audio.js';
import {synthesize,gentlePcm} from './speech.js';

import {SettingsStore} from './settings.js';
import {registerCommands} from './commands.js';
import {createSecurityScan} from './security-scan.js';
import {createDiagnostics} from './diagnostics.js';
import {createAdminController} from './admin.js';
import {createPanelRefresher} from './panel.js';
import {InteractionLimits} from './limits.js';
import {createDensukeController} from './densuke-ui.js';
import {PersonalReadingsStore} from './personal-readings.js';
import {safeNetworkCode} from './server-network-codes.js';
import {createForumTagsController} from './forum-tags.js';
import {createChipTools} from './chip-tools.js';
import {GameWalletStore} from './game-wallets.js';
import {ScheduleStore} from './schedule-store.js';
import {createScheduleController} from './schedule-ui.js';
import {sharedScheduleAccess,createSharedScheduleController} from './shared-schedule-ui.js';
import {interactionRoute,createInteractionHandlers} from './interaction-routing.js';
import {createFourController} from './four-ui.js';
import {createChipAccountController} from './chip-account-ui.js';
import {createRpsController} from './rps-ui.js';
import {createCasinoController} from './casino-ui.js';
import {createBlackjackController} from './blackjack-ui.js';
import {createProfileController} from './profile-ui.js';
import {TrpgStore} from './trpg-store.js';
import {createScenarioController} from './scenario-ui.js';
import {createTrpgController} from './trpg-ui.js';
import {text,themed,themeForNamespace,openButton,cancelButton,countdownCard,waitingCard,menuHomeButton} from './ui.js';
const {payload}=themed('voice');
// The release tree, package cache and disk belong to one Bot process.
const estimateCapacity=createUpdateCapacity();
export async function createGuildRuntime({client,guild,root,env,runtimeEnv,resourcePresence,updateClient,diceJudge,scenarioSearch,voiceProbe,botVersion,network,globalBusy,voiceBusy,readingActive=()=>false,sharedResources,scheduleHub,initialMonth=()=>null}) {
const settings=new SettingsStore(`${root}/settings.json`,{version:1,lobbyId:null,targetIds:[],seconds:5,voice:true,enforce:true,panel:null});
await settings.load();
const shortcuts=await new ShortcutStore(`${root}/shortcuts.json`).load().catch(()=>{console.warn('ボタン配置を読み込めないため標準の配置を使います。');return null;});
const personalReadings=await new PersonalReadingsStore(`${root}/personal-readings.json`).load().catch(()=>{
  console.warn('本人用の読み方を読めないため、登録を停止し辞書の読み方で告知します。');
  return null;
});
const trpgStore=await new TrpgStore(`${root}/trpg.json`).load();
const scheduleStore=scheduleHub?scheduleHub.view(guild.id):await new ScheduleStore(`${root}/schedules.json`).load();
let stopScheduleRefresh=()=>{};
const gameWallets=await new GameWalletStore(`${root}/game-wallets.json`).load();
const backupEnabled=env.ASTRAL_BACKUP_TTS==='1';
const globalAccess=i=>globalNetworkAdmin(client,env.GUILD_ID,guild,i);
const maintenanceBlocker=()=>readingActive()?'reading':voiceProbe.busy?'measuring':globalBusy()?'active':null;
const versions=createVersionController({updater:updateClient,estimateCapacity,access:globalAccess,blocker:maintenanceBlocker});
const queue=sharedResources.entryQueue, pending=new Map(),grants=new Map();
const limits=new InteractionLimits(),timing=createInteractionTiming();
let chatDice,speedMeasurements,restarts,runtimeSettings,mainMenu,backupReader,banner,imageWorkshop,admin,densuke,trpg,profile,blackjack,casino,rps,four,schedule,sharedSchedules,interactionHandlers,chipAccount,chipTools,forumTags,refreshPanel,ready=false,stopping=false,revision=0;
const quiet=async operation=>{try{await operation();}catch{}};
// The serial queue owns VC operations, not the time Discord takes to
// deliver the last edit. Still include these requests in update/drain checks.
const finalEdits=new Set();
function trackEdits(...edits){
  const done=Promise.allSettled(edits);
  finalEdits.add(done);
  void done.then(()=>finalEdits.delete(done));
}
const updateJob=(job,render)=>job.progress.show(()=>!job.moving&&!job.abort.signal.aborted?render():null);
const finishJob=(job,message)=>job.progress.finish(()=>message);
const status=(job,title,description,components=[],state='normal')=>finishJob(job,payload(title,description,{components,state}));
const cancelJob=(job,reason)=>{
  job.abort.abort(new EntryError(reason));
  if(!job.started && pending.get(job.userId)===job)pending.delete(job.userId);
};
const configured=()=>{const c=settings.get();if(!c.lobbyId || !c.targetIds.length)throw new EntryError('管理者が /admin の「VC設定」でロビーと行き先を設定してください。');return c;};

async function validate(job,{freshMember=true,freshChannel=false}={}) {
  if(sharedResources?.imageBusy)throw new EntryError('画像の処理中です。完了後に入室してください。');
  if(voiceProbe?.busy)throw new EntryError('処理速度を測定中です。完了または中断後に入室してください。');
  job.abort.signal.throwIfAborted();
  if(job.revision !== revision) throw new EntryError('設定が変更されたため中止しました。');
  const c=configured();
  if(c.voice&&(backupReader?.active||readingActive()))throw new EntryError('メイン・サブの読み上げ中です。開始したサーバーで停止してから入室してください。');
  const [member,channel,bot]=await Promise.all([
    !freshMember&&guild.members.cache?.get(job.userId)||guild.members.fetch({user:job.userId,force:true}),
    !freshChannel&&guild.channels.cache?.get(job.channelId)||guild.channels.fetch(job.channelId,{force:freshChannel}),
    freshChannel?guild.members.fetchMe({force:true}):guild.members.me,
  ]);
  job.abort.signal.throwIfAborted();
  if(job.revision !== revision) throw new EntryError('設定が変更されたため中止しました。');
  if(c.voice&&(backupReader?.active||readingActive()))throw new EntryError('メイン・サブの読み上げ中です。開始したサーバーで停止してから入室してください。');
  if(!member||member.id!==job.userId||channel?.id!==job.channelId||!bot)throw new EntryError('入室先と権限を確認できませんでした。');
  if (member.voice.channelId !== c.lobbyId) throw new EntryError('ロビー退出により中止しました。');
  if (!canEnter(channel, member, bot, c.lobbyId, c.targetIds)) throw new EntryError('行き先の登録・閲覧権限・Bot権限・空き状況を確認してください。');
  if (c.voice && !channel.permissionsFor(bot).has(P.Speak)) throw new EntryError('Botの発言権限がありません。');
  job.channelName=channel.name;
  return {member, channel};
}
async function run(job) {
  job.started=true;job.ahead=0;const finishActivity=resourcePresence.activity();
  let audio,notice;
  job.phase='validation';
  const step=(phase,title,description)=>{
    job.phase=phase;
    void updateJob(job,()=>payload(title,description,{components:[cancelButton(job)]}));
  };
  try {
    const c=job.config;
    let {member,channel}=await validate(job,{freshChannel:true});
    if(c.voice){
      step('synthesis','音声を準備',`ずんだもんが **${text(member.displayName)}** さんの参加をお知らせします。`);
      const wav=await synthesize(member.displayName,job.abort.signal,c.words??[],personalReadings?.get(member.id)??null);
      ({member,channel}=await validate(job,{freshChannel:true}));
      job.phase='connection';
      audio=await connectSpeech(channel,gentlePcm(wav,c.volume??30),job.abort.signal);
      await validate(job,{freshMember:false});
      step('playback','参加をお知らせ中',`**${text(channel.name)}** に音声で参加を予告しています。\n読み上げが終わるとカウントダウンが始まります。`);
      await audio.start();
      ({member,channel}=await validate(job,{freshChannel:true}));
    }
    job.phase='notice';
    const announcement=payload('✦  参加予告',`**${text(member.displayName)}** さんが **${c.seconds}秒後** に参加します。`);
    announcement.embeds[0].setThumbnail(member.displayAvatarURL());
    if(c.voice)announcement.embeds[0].setDescription(announcement.embeds[0].data.description+'\n\nVOICEVOX:ずんだもん');
    notice = await channel.send(announcement);
    job.deadline=performance.now()+c.seconds*1000;job.phase='countdown';
    await entryCountdown({
      deadline:job.deadline,signal:job.abort.signal,
      validate:async()=>{
        await validate(job,{freshMember:false});
        if(audio&&!audio.healthy())throw new EntryError('音声接続が切れたため中止しました。');
      },
      show:remaining=>{void updateJob(job,()=>remaining===secondsLeft(job.deadline)?
        {...countdownCard(job.channelName,remaining,c.seconds),components:[cancelButton(job)]}:null);},
    });
    ({member, channel} = await validate(job,{freshChannel:true}));
    if (audio && !audio.healthy()) throw new EntryError('音声接続が切れたため中止しました。');
    job.abort.signal.throwIfAborted();
    if(member.voice.channelId!==c.lobbyId)throw new EntryError('ロビー退出により中止しました。');
    job.phase='move';
    job.moving = true;
    const grant = {channelId:channel.id,lobbyId:c.lobbyId,revision}; grants.set(member.id, grant);
    const forget=()=>{if(grants.get(member.id)===grant)grants.delete(member.id);};
    try{await member.voice.setChannel(channel,'入室予告が完了');}
    catch(error){
      // A transport error can precede a late successful voice update. Do not
      // send a second move or force that late update back to the lobby.
      const rejected=Number.isInteger(error?.status)&&error.status>=400&&error.status<500||[40032,50001,50013,10003,10007].includes(error?.code);
      if(rejected)forget();else job.uncertain=true;
      throw error;
    }finally{if(grants.get(member.id)===grant)setTimeout(forget,10000).unref();}
    const completed=payload('✦  入室しました',`**${text(member.displayName)}** さん、ようこそ。`,{state:'success'});
    if(c.voice)completed.embeds[0].setDescription(completed.embeds[0].data.description+'\n\nVOICEVOX:ずんだもん');
    trackEdits(quiet(()=>notice.edit(completed)),
      status(job,'✦  入室しました',`**${text(channel.name)}** に移動しました。`,[],'success'));
  } catch (error) {
    const phase=job.phase;
    const edits=[];
    if(notice){
      const cancelled=job.uncertain?payload('移動の結果を確認してください','VCへの移動結果を確認できません。自動で移動し直すことはありません。',{state:'warning'}):
        payload('入室取り消し','この参加予告は取り消されました。',{state:'error'});
      if(job.config.voice)cancelled.embeds[0].setDescription(cancelled.embeds[0].data.description+'\n\nVOICEVOX:ずんだもん');
      edits.push(quiet(()=>notice.edit(cancelled)));
    }
    const failures={synthesis:'音声を生成できませんでした。管理者にVOICEVOXのセットアップ確認をお願いしてください。',connection:'VCに接続できませんでした。Botの接続権限や音声接続を確認してください。',playback:'音声を再生できませんでした。Botの発言権限・サーバーミュートを確認してください。',notice:'参加予告を送信できませんでした。Botの送信・埋め込み権限を確認してください。',move:'VCへ移動できませんでした。空き状況とBotのメンバー移動権限を確認してください。'};
    const reason=job.abort.signal.reason;
    if(job.uncertain)edits.push(status(job,'移動結果を確認してください','移動結果を確認できません。現在いるVCを確認してから操作してください。自動で移動し直すことはありません。',[new ActionRowBuilder().addComponents(menuHomeButton())],'warning'));
    else if(!job.manualCancel)edits.push(status(job,'✧  入室を中止',job.abort.signal.aborted?reason instanceof EntryError?reason.message:'入室をキャンセルしました。':error instanceof EntryError?error.message:failures[phase]??'行き先や権限を確認して、もう一度選んでください。',[openButton()],'error'));
    if(edits.length)trackEdits(...edits);
    if(!job.abort.signal.aborted&&!(error instanceof EntryError))console.error('入室処理:',phase,safeNetworkCode(error));
  } finally {
    try{audio?.close();}finally{finishActivity();if(pending.get(job.userId)===job)pending.delete(job.userId);}
  }
}
async function choose(interaction) {
  const existing=pending.get(interaction.user.id);
  if(existing && !existing.abort.signal.aborted){
    let visible;
    try{
      const [member,channel]=await Promise.all([guild.members.fetch({user:existing.userId,force:true}),guild.channels.fetch(existing.channelId,{force:true})]);
      if(channel?.permissionsFor(member)?.has(P.ViewChannel))visible=channel;
    }catch{/* The owner can still cancel without disclosing a hidden destination. */}
    if(pending.get(existing.userId)===existing&&!existing.abort.signal.aborted){
      await interaction.editReply(reservationScreen(existing,visible));return;
    }
  }
  const c=configured();
  if(c.voice&&(backupReader?.active||readingActive()))throw new EntryError('メイン・サブの読み上げ中です。開始したサーバーで停止してから入室してください。');
  const member = await guild.members.fetch({user:interaction.user.id,force:true});
  if(c.voice&&(backupReader?.active||readingActive()))throw new EntryError('メイン・サブの読み上げ中です。開始したサーバーで停止してから入室してください。');
  if(member.voice.channelId!==c.lobbyId){await interaction.editReply(await lobbyEntryGuide({guild,member,lobbyId:c.lobbyId}));return;}
  const choices=availableDestinations(guild,member,c);
  if(choices.length>125)throw new EntryError('入室先VCの数を125個以下にしてください。');
  await interaction.editReply(destinationScreen(choices,c.seconds,interaction.customId));
}
let entryChange;
function blockEntries(stage){
  entryChange=stage;
  return ()=>{if(entryChange===stage)entryChange=undefined;};
}
const pendingTickets=stage=>[...pending.values()].filter(job=>!job.moving&&!job.abort.signal.aborted&&entryAffected(stage,job.channelId)).map(job=>job.ticket);
function settingsChanged(stage) {
  // A removed VC only affects its own queue. Other rooms keep their countdown.
  if(stage.action!=='remove')revision++;
  for(const job of pending.values())if(!job.moving&&entryAffected(stage,job.channelId)){
    cancelJob(job,'設定が変更されたため予約を取り消しました。行き先を選び直してください。');
    if(!job.started)trackEdits(status(job,'✧  予約を取り消しました',job.abort.signal.reason.message,[openButton()]));
  }
}
    await Promise.all([guild.channels.fetch(),guild.members.fetchMe()]);
    chatDice=createChatDice({guild,judge:diceJudge.enabled?diceJudge:null,enabled:()=>ready&&!stopping&&settings.chatDiceEnabled});
    speedMeasurements=createBenchmarkController({guild,access:globalAccess,probe:voiceProbe,onDiagnostic:info=>console.warn('速度測定の操作:',`v${botVersion}`,JSON.stringify(info))});
    backupReader=createBackupReader({guild,enabled:backupEnabled,voiceBusy:()=>voiceProbe.busy||voiceBusy()||resourcePresence.activeCount>1,volume:()=>settings.speechVolume,activity:()=>resourcePresence.activity(),onDiagnostic:failure=>console.warn('読み上げ停止:',failure.code,`v${botVersion}`,JSON.stringify(failure.info??{}))});
    const bannerState=user=>({key:user.banner??null,url:user.bannerURL({extension:'png',size:1024})??null});
    banner=createBannerController({guild,access:globalAccess,current:async()=>{try{return bannerState(await client.user.fetch(true));}catch{throw new EntryError('現在のバナーを取得できませんでした。少し待ってから「現在を確認」を押してください。');}},update:async image=>{try{return bannerState(await sharedResources.banner(()=>client.user.setBanner(image)));}catch(error){if(error instanceof SharedBotResourceError)throw error;throw new EntryError('バナーの反映を確認できませんでした。「現在を確認」で状態を確認してからお試しください。');}}});
    imageWorkshop=createImageWorkshop({guild,convert:(input,options)=>sharedResources.image(input,options),canProcess:()=>!voiceProbe.busy&&!voiceBusy()});
    const panels=createPanelStartup({
      lobby:()=>settings.get().panel?refreshPanel(false):undefined,
      schedule:async()=>{await initialMonth();if(!stopping)return schedule.refresh();},
      characters:()=>trpg.refreshPanels(),
    });
    refreshPanel=createPanelRefresher({settings,guild,active:()=>!stopping});
    await registerCommands(guild);
    densuke=createDensukeController({email:guild.id===env.GUILD_ID?env.DENSUKE_EMAIL:undefined,settings,guild});
    forumTags=createForumTagsController({guild});
    schedule=createScheduleController({guild,store:scheduleStore,active:()=>!stopping,...(scheduleHub?{refreshShared:scheduleHub.refresh,access:async(i,admin)=>{if(admin){try{await globalAccess(i);}catch{throw new ScheduleError('予定表の管理・共有には、このチャンネルの閲覧権限と、メイン・操作先の両サーバーの管理者権限が必要です。');}}else return sharedScheduleAccess(guild,i);}}:{})});
    if(scheduleHub)stopScheduleRefresh=scheduleHub.register(guild.id,schedule.refresh);
    sharedSchedules=createSharedScheduleController({guild,store:scheduleStore,openCalendar:schedule.openShared});
    chipAccount=createChipAccountController({guild,wallet:gameWallets});
    four=createFourController({guild});
    rps=createRpsController({guild});
    chipTools=createChipTools({guild,wallet:gameWallets});
    casino=createCasinoController({guild,wallet:gameWallets,openWork:i=>chipTools.openWork(i)});
    blackjack=createBlackjackController({guild,wallet:gameWallets,openWallet:i=>chipAccount.openSelf(i),openTransfer:i=>chipTools.openTransfer(i),openCasual:i=>rps.open(i),openFour:i=>four.open(i),openWork:i=>chipTools.openWork(i),openCasino:(i,kind)=>casino.open(i,kind),casinoCurrent:i=>casino.current(i)});
    profile=createProfileController({store:personalReadings,guild,words:()=>settings.get().words});
    const scenarios=createScenarioController({guild,client,service:scenarioSearch,adminAccess:globalAccess,active:()=>!stopping&&network.ids().includes(guild.id)});
    mainMenu=createMainMenu({guild,shortcuts,capabilities:i=>{
      const job=pending.get(i.user.id),reading=backupReader.state;
      return {entryPending:!!job&&!job.abort.signal.aborted,entryAhead:job?.ahead,gameActive:blackjack.current(i)?.game?.phase==='playing',readingWaiting:reading?.owner===i.user.id?reading.queue.length:undefined,readingOwned:reading?.owner===i.user.id,readingPaused:reading?.owner===i.user.id&&reading.paused,readingEnabled:backupEnabled,diceEnabled:settings.chatDiceEnabled,diceFullContent:client.options.intents.has(GatewayIntentBits.MessageContent)};
    },openVc:i=>choose(i),openRead:(i,action)=>backupReader.handle(i,action),openGame:i=>blackjack.lobby(i),openProfile:i=>profile.open(i),openWallet:i=>chipAccount.openSelf(i),openCalendar:i=>sharedSchedules.open(i),openWorkshop:i=>imageWorkshop.open(i),openScenario:i=>scenarios.open(i)});
    trpg=createTrpgController({store:trpgStore,guild,active:()=>!stopping});
    restarts=createRestartController({guild,access:globalAccess,store:runtimeEnv,rpc:updateClient,supported:env.ASTRAL_RESTART_PROTOCOL==='1'&&process.connected,blocker:maintenanceBlocker});
    runtimeSettings=createRuntimeEnvController({guild,access:globalAccess,store:runtimeEnv,active:()=>!stopping,
      scenarioApi:()=>({configured:!!env.OPENAI_API_KEY?.trim(),online:scenarioSearch?.online,content:client.options.intents.has(GatewayIntentBits.MessageContent)})});
    admin=createAdminController({settings,guild,shortcuts,homeStatus:()=>({
      version:botVersion,entries:pending.size,speech:backupReader.active,paused:backupReader.state?.paused,
      waiting:backupReader.state?.queue.length,voiceStopped:!backupReader.active&&!!backupReader.lastFailure,
      restart:guild.id===env.GUILD_ID&&runtimeEnv.snapshot?.().pending===true,
    }),securityScan:createSecurityScan(),refreshPanel,changed:settingsChanged,pendingTickets,blockEntries,openDensuke:i=>densuke.open(i),openTrpg:i=>trpg.open(i),openScenarios:i=>scenarios.admin(i),openForum:i=>forumTags.open(i),openChips:i=>chipAccount.openAdmin(i),openSchedule:i=>schedule.openAdmin(i),openUpdates:i=>versions.open(i),openBanner:i=>banner.open(i),openRuntime:i=>runtimeSettings.open(i),openRestart:i=>restarts.open(i),openPerformance:i=>speedMeasurements.open(i),openServers:i=>network.ui.open(i),jevTest:diceJudge,jevAccess:globalAccess,diagnose:createDiagnostics({settings,guild,startup:panels.snapshot,interactionTiming:timing.snapshot,diceState:()=>({enabled:settings.chatDiceEnabled,fullContent:client.options.intents.has(GatewayIntentBits.MessageContent),judge:diceJudge.snapshot(),activity:chatDice.snapshot()}),version:botVersion,pendingCount:()=>pending.size,backupState:()=>({enabled:backupEnabled,active:backupReader.active,lastFailure:backupReader.lastFailure,metrics:backupReader.state?.metrics,waiting:backupReader.state?.queue.length,paused:backupReader.state?.paused})})});
    interactionHandlers=createInteractionHandlers({serverNetwork:network.ui,scenarios,mainMenu,backupReader,speedMeasurements,restarts,runtimeSettings,banner,imageWorkshop,versions,admin,densuke,trpg,profile,forumTags,sharedSchedules,schedule,blackjack,casino,rps,four,chipAccount,chipTools});
async function interaction(interaction) {
  if (!ready || interaction.guildId !== guild.id) return;
  if(interaction.isAutocomplete?.())return suggestCommand(interaction);
  const route=interactionRoute(interaction);if(!route)return;
  const finishTiming=timing.observe(interaction,route.namespace);
  const command=route.kind==='command',component=route.kind==='component'&&route.target==='vc';
  const menuComponent=route.kind==='component'&&route.target==='menu';
  const featureComponent=route.kind==='component'&&!['vc','menu'].includes(route.target);
  let finishActivity=()=>{};
  let vcPhase='ack',vcAckStarted;
  try {
    // Acknowledge performance buttons before presence updates and other bookkeeping.
    if(featureComponent&&route.target==='perf'&&!await speedMeasurements.acknowledge(interaction))return;
    const cancellation=interaction.isButton() && interaction.customId.startsWith('vc:cancel:');
    if(!cancellation) {
      const wait=limits.consume(interaction.user.id,component && interaction.isStringSelectMenu());
      if(wait) {
        const notice=payload('✧  少しお待ちください',`操作が続いています。**${wait}秒後** にもう一度お試しください。${pending.has(interaction.user.id)?'入室予約はキャンセルできます。':''}`);
        await quiet(()=>interaction.deferred||interaction.replied?interaction.editReply(notice):interaction.reply({...notice,flags:MessageFlags.Ephemeral}));
        return;
      }
    }
    let cancelTarget;
    if(route.target==='vc'){
      vcAckStarted=performance.now();
      if(cancellation){
        cancelTarget=pending.get(interaction.user.id);
        if(!cancelTarget || interaction.customId!==`vc:cancel:${cancelTarget.interaction.id}` || cancelTarget.moving||cancelTarget.abort.signal.aborted){
          await interaction.reply({...payload('✦  キャンセルできません','この予約は終了済み、またはVCへの移動を開始しています。'),flags:MessageFlags.Ephemeral});
          return;
        }
        await interaction.deferUpdate();
      }else if(interaction.isStringSelectMenu() || interaction.isButton()&&(interaction.customId.startsWith('vc:page:')||interaction.message?.flags?.has(MessageFlags.Ephemeral))){
        await interaction.deferUpdate();
      }else{
        await interaction.deferReply({flags:MessageFlags.Ephemeral});
      }
      vcPhase='response';
    }
    finishActivity=resourcePresence.activity();
    speedMeasurements?.leave(interaction);
    imageWorkshop?.leave(interaction);
    if(route.target!=='vc'){
      if(stopping)throw new EntryError('Botを終了しています。');
      await interactionHandlers.get(route.target)(interaction);return;
    }
    if (cancelTarget) {
      if(pending.get(interaction.user.id)!==cancelTarget || cancelTarget.moving||cancelTarget.abort.signal.aborted){
        await interaction.followUp({...payload('✦  キャンセルできません','この予約は終了済み、またはVCへの移動を開始しています。'),flags:MessageFlags.Ephemeral});
        return;
      }
      cancelTarget.manualCancel=true;
      cancelJob(cancelTarget,'入室をキャンセルしました。');
      const result=payload('✦  入室をキャンセルしました','入室先を選び直せます。',{components:[openButton()]});
      if(interaction.message?.id&&cancelTarget.interaction.message?.id&&interaction.message.id!==cancelTarget.interaction.message.id){
        await Promise.all([finishJob(cancelTarget,result),interaction.editReply(result)]);
      }else{
        await cancelTarget.progress.finish(()=>null);
        await interaction.editReply(result);
      }
      return;
    }
    if (stopping) throw new EntryError('Botを終了しています。');
    if (!interaction.isStringSelectMenu()) {await choose(interaction); return;}
    if (pending.has(interaction.user.id)) throw new EntryError('すでに入室待ちです。先にキャンセルしてください。');
    if (queue.size >= 20) throw new EntryError('入室待ちが多いため、少し後でお試しください。');
    if(!/^vc:select:[0-4]$/u.test(interaction.customId)||interaction.values?.length!==1)throw new EntryError('入室先を選び直してください。');
    const job = {ticket:Symbol(),userId:interaction.user.id,channelId:interaction.values[0],progress:entryProgress(message=>interaction.editReply(message)), interaction, abort:new AbortController(), moving:false,revision,config:configured()};
    await validate(job);
    if (stopping) throw new EntryError('Botを終了しています。');
    if (pending.has(job.userId)) throw new EntryError('すでに入室待ちです。');
    if(queue.size>=20||finalEdits.size>=20)throw new EntryError('入室待ちが多いため、少し後でお試しください。');
    job.channelName??='選択したVC';
    if(entryChange&&entryAffected(entryChange,job.channelId))throw new EntryError('入室設定を保存しています。少し待ってから選び直してください。');
    if(job.revision!==revision||!configured().targetIds.includes(job.channelId))throw new EntryError('入室設定が変わりました。行き先を選び直してください。');
    pending.set(job.userId,job);
    void queue.add(()=>run(job),{signal:job.abort.signal,onPosition:ahead=>{
      if(job.started || job.abort.signal.aborted)return;
      job.ahead=ahead;void updateJob(job,()=>({...waitingCard(job.channelName,ahead,job.config.seconds),components:[cancelButton(job)]}));
    }}).catch(error=>{if(!job.abort.signal.aborted)console.error('キュー:',safeNetworkCode(error));})
      .finally(()=>{if(pending.get(job.userId)===job)pending.delete(job.userId);});
  } catch (error) {
    if([DiscordError.UnknownInteraction,DiscordError.InteractionHasAlreadyBeenAcknowledged].includes(error?.code)){
      const elapsedMs=vcAckStarted===undefined?null:Math.round(performance.now()-vcAckStarted);
      const ageMs=Number.isFinite(interaction.createdTimestamp)?Math.max(0,Date.now()-interaction.createdTimestamp):null;
      console.warn(route.target==='vc'?'VC操作:':'操作応答:',JSON.stringify({...(route.target==='vc'?{phase:vcPhase}:{feature:route.namespace}),code:error.code,ageMs,elapsedMs}));
      return;
    }
    const content = error instanceof EntryError ? error.message : '操作に失敗しました。設定や権限を確認してください。';
    const components=menuComponent||(command&&interaction.commandName==='menu')?[new ActionRowBuilder().addComponents(menuHomeButton())]:featureComponent || (command && ['admin','game','read'].includes(interaction.commandName))?[]:[openButton(),personalReadingButton().addComponents(menuHomeButton())];
    if (interaction.deferred || interaction.replied) await quiet(() => interaction.editReply(payload('✧  確認してください',content,{state:'error',components,feature:themeForNamespace(route.namespace)})));
    else await quiet(() => interaction.reply({...payload('✧  確認してください',content,{state:'error',components,feature:themeForNamespace(route.namespace)}),flags:MessageFlags.Ephemeral}));
    const source=route.namespace;
    console.error('操作:',safeNetworkCode(error),'機能:',source);
  }finally{finishTiming();finishActivity();}
}
function message(message){
  if(!ready||stopping||message.guildId!==guild.id)return;
  if(scenarios.threads.message(message))return true;
  backupReader?.onMessage(message);void chatDice?.onMessage(message);
}
function revalidate(change){void backupReader?.revalidate(change);}
function channelDelete(channel){scenarios.threads.drop(channel.id);void backupReader?.onChannelDelete(channel);}
function voice(before,after) {
  void backupReader?.onVoiceChange(before,after);
  if (!ready || stopping || after.guild.id !== guild.id || after.member?.user.bot || before.channelId === after.channelId) return;
  const c=settings.get();
  const grant = grants.get(after.id);
  if(grant){
    // A grant covers exactly the first transition out of this lobby.
    grants.delete(after.id);
    if(grant.revision===revision&&grant.lobbyId===before.channelId&&grant.channelId===after.channelId)return;
  }
  const job = pending.get(after.id);
  if (job && !job.moving && after.channelId !== c.lobbyId) {
    cancelJob(job,'ロビーから退出したため予約を取り消しました。');
    if(!job.started)trackEdits(status(job,'✧  予約を取り消しました',job.abort.signal.reason.message,[openButton()]));
  }
  if (c.enforce && c.lobbyId && c.targetIds.includes(after.channelId) && after.channelId !== c.lobbyId) {
    return resourcePresence.track(()=>after.setChannel(c.lobbyId,'予告付き入室にはロビーをご利用ください')).catch(error=>{
      if(error?.code===DiscordError.TargetUserIsNotConnectedToVoice)return;
      const code=Number.isInteger(error?.code)?error.code:null;
      const kind=error?.name==='AbortError'?'AbortError':error?.name==='TimeoutError'?'TimeoutError':'Error';
      console.warn('ロビー移動:',JSON.stringify({code,kind}));
    });
  }
}

return {
 guild,settings,refresh:panels.refresh,
 interaction,message,revalidate,channelDelete,voice,threadClosed:scenarios.threads.drop,
 activate(){if(!stopping){ready=true;panels.activate();}},
 readingActive:()=>!!backupReader?.active,
 voiceBusy:()=>!!backupReader?.active||pending.size>0||queue.size>0,
 busy:()=>scenarios.threads.busy||scenarioSearch?.busy===true||updateBusy({pending:pending.size+finalEdits.size,accounts:gameWallets.accounts.values(),sessions:[blackjack?.sessions,rps?.sessions,four?.sessions,chipTools?.work]})||!!backupReader?.active||scheduleHub?.busy===true,
 freeze(){stopping=true;ready=false;panels.stop();stopScheduleRefresh();scenarios.close();banner?.close();imageWorkshop?.close();void backupReader?.close();for(const job of pending.values())job.abort.abort();},
 async drain(){await backupReader?.close();await Promise.all([...finalEdits,shortcuts?.tail,settings.tail,personalReadings?.tail,trpgStore.tail,scheduleStore.tail,gameWallets.tail]);},
};
}
