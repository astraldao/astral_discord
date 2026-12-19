import {ActionRowBuilder,StringSelectMenuBuilder,ButtonBuilder,ButtonStyle,ChannelType,PermissionFlagsBits as P} from 'discord.js';
import {canEnter} from './queue.js';
import {optionText} from './compact-controls.js';
import {themed,menuHomeButton,choiceNavigation,personalReadingButton,cancelButton,text} from './ui.js';
import {secondsLeft} from './entry-progress.js';
const {payload}=themed('voice');
export class EntryError extends Error{}

export function reservationScreen(job,channel,now=performance.now()){
  const remaining=job.deadline!==undefined?secondsLeft(job.deadline,now):0;
  const state=job.moving?'VCへ移動しています。':
    !job.started&&job.ahead?`順番待ち · 前に **${job.ahead}人**`:
    job.deadline!==undefined?remaining?`入室まで **あと${remaining}秒**`:'移動前の確認中です。':
    ({synthesis:'参加告知の音声を準備中です。',connection:'音声チャンネルへの接続中です。',playback:'参加を音声でお知らせしています。',notice:'参加予告を送信中です。'})[job.phase]??'入室先を確認しています。';
  const buttons=cancelButton(job);
  buttons.components[0].setLabel('予約を取消').setDisabled(job.moving);
  buttons.addComponents(new ButtonBuilder().setCustomId('menu:vc').setLabel('更新').setStyle(ButtonStyle.Secondary),menuHomeButton());
  const body=[channel?`**${text(channel.name)}**`:'',state,!job.moving&&!job.deadline?`予告後に${job.config.seconds}秒待って移動します。`:''].filter(Boolean).join('\n');
  return {...payload('入室予約',body,{components:[buttons]}),attachments:[]};
}

// Only a freshly fetched, visible lobby may appear in the private guide.
export async function lobbyEntryGuide({guild,member,lobbyId}){
  let lobby;
  try{lobby=await guild.channels.fetch(lobbyId,{force:true});}catch{}
  const visible=lobby?.type===ChannelType.GuildVoice&&lobby.permissionsFor(member)?.has(P.ViewChannel);
  const connect=visible&&lobby.permissionsFor(member)?.has(P.Connect);
  const steps=connect?`1. <#${lobby.id}> に参加する\n2. この画面に戻り「入室先を確認」を押す\n3. 行き先を選ぶ`:'管理者にロビーVCの閲覧・接続権限と設定を確認してもらってください。';
  return {...payload('VCに入る',`**ロビーへの参加が必要です**\n\n${steps}`,{state:connect?'normal':'warning',components:[
    new ActionRowBuilder().addComponents(...(visible?[new ButtonBuilder().setLabel('ロビー').setStyle(ButtonStyle.Link).setURL(`https://discord.com/channels/${guild.id}/${lobby.id}`)]:[]),new ButtonBuilder().setCustomId('menu:vc').setLabel('入室先を確認').setStyle(connect?ButtonStyle.Primary:ButtonStyle.Secondary),menuHomeButton()),
  ]}),attachments:[]};
}

// discord.js constructs channel.members by scanning all voice states each time.
// Reuse counts only for this screen. Admission and the move still recheck live capacity.
export function availableDestinations(guild,member,config){
  const states=guild.voiceStates?.cache,counts=states?new Map():null;
  if(states)for(const state of states.values()){
    const id=state.channelId,user=state.member?.user;
    if(id&&user&&!user.bot)counts.set(id,(counts.get(id)??0)+1);
  }
  const bot=guild.members.me;
  return config.targetIds.map(id=>guild.channels.cache.get(id))
    .filter(c=>canEnter(c,member,bot,config.lobbyId,config.targetIds,counts)&&(!config.voice||c.permissionsFor(bot).has(P.Speak)))
    .sort((a,b)=>a.rawPosition-b.rawPosition)
    .map(c=>({id:c.id,name:c.name,parent:c.parent?.name,limit:c.userLimit,count:counts?counts.get(c.id)??0:c.members.filter(m=>!m.user.bot).size}));
}
export function destinationScreen(choices,seconds,customId){
  const [,requested,filter='all']=customId?.match(/^vc:page:([0-4])(?::(empty|occupied))?$/)??[];
  const empty=choices.filter(c=>c.count===0).length,occupied=choices.length-empty;
  const shown=filter==='all'?choices:choices.filter(c=>filter==='empty'?c.count===0:c.count>0);
  const pages=Math.max(1,Math.ceil(shown.length/25)),page=Math.min(Number(requested??0),pages-1);
  const labels={all:'すべて',empty:'空室',occupied:'参加者あり'},controls=[];
  if(shown.length){
    const menu=new StringSelectMenuBuilder().setCustomId(`vc:select:${page}`).setPlaceholder('入室するVCを選ぶ')
      .addOptions(shown.slice(page*25,page*25+25).map(c=>({label:optionText(c.name),value:c.id,
        description:optionText(`${c.count}${c.limit?` / ${c.limit}`:''}人 · ${c.parent??'カテゴリなし'}`)})));
    controls.push(new ActionRowBuilder().addComponents(menu));
  }
  const nav=choiceNavigation(page,pages,filter);
  controls.push(nav);
  if(filter!=='all'||choices.length>=5&&empty&&occupied){
    const filters=Object.entries(labels).filter(([key])=>key!==filter).map(([key,label])=>new ButtonBuilder()
      .setCustomId(`vc:page:0${key==='all'?'':`:${key}`}`).setLabel(label).setStyle(ButtonStyle.Secondary));
    if(pages===1)nav.addComponents(filters);
    else controls.push(new ActionRowBuilder().addComponents(filters));
  }
  controls.push(personalReadingButton().addComponents(menuHomeButton()));
  const counts=choices.length?`空室 ${empty}件 · 参加者あり ${occupied}件（Botを除く）`:'';
  const heading=filter==='all'?'入室できるVC':labels[filter];
  const hint=shown.length?`選ぶと参加予告が始まります。告知の終了から **${seconds}秒後** に入室します。`:
    choices.length?'条件に合うVCがなくなりました。「すべて」で他の入室先を確認できます。':'現在入室できるVCがありません。空き状況を更新するか、管理者にVC設定と権限の確認を依頼してください。';
  return {...payload('✦  入室先を選択',`${heading} **${shown.length}件**${pages>1?` · ${page+1}/${pages}ページ`:''}${counts?`\n${counts}`:''}\n\n${hint}`,{components:controls,state:shown.length?'normal':'warning'}),attachments:[]};
}
