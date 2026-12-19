import {ActionRowBuilder,ButtonBuilder,ButtonStyle,PermissionFlagsBits as P} from 'discord.js';
import {runtimeVariables,runtimeValueLabel} from './runtime-env.js';
import {themed,adminHomeButton,adminSectionButton,menuHomeButton} from './ui.js';
import {createMaintenanceController,maintenanceHint,MaintenanceIssue} from './maintenance.js';
const {payload}=themed('admin');
const row=(...c)=>new ActionRowBuilder().addComponents(...c);
const button=(s,a,label,style=ButtonStyle.Secondary)=>new ButtonBuilder().setCustomId(`restart:${s.id}:${s.turn}:${a}`).setLabel(label).setStyle(style);
const active=d=>['scheduled','restarting'].includes(d.phase);
const titles={scheduled:'再起動を受け付けました',restarting:'再起動中です',complete:'再起動が完了しました',restored:'起動設定を戻して復旧しました',blocked:'再起動を見送りました',failed:'再起動を完了できませんでした'};
export function restartScreen(s,store,block=null){
  const d=s.data,state=store.snapshot(),busy=active(d),hint=maintenanceHint(block),review=d.supported&&s.confirm&&!busy&&!hint;
  const heading=hint&&!busy?'再起動の前に':Object.hasOwn(titles,d.phase)?titles[d.phase]:'現在の版で再起動できます';
  const description=busy?'再接続後に /admin から開き直してください。':hint??(d.phase==='blocked'?'保存した設定と進行中の操作を確認してください。':'入室・読み上げ・ゲームなどの進行中は見送ります。');
  let body=!d.supported?'**起動プロセスの切り替えが必要です**\nQuaxly側で一度だけBotを再起動してください。以後はこのボタンで再起動できます。':
    review?`**現在の版で再起動しますか？**\n保存済みの設定を反映して再接続します。起動に失敗した場合は、直前の設定へ戻して復旧を試みます。`:
    `**${heading}**\n${description}\nGitHubからの取得やバージョン変更は行いません。`;
  body+=state.pending?'\n\n**再起動待ちの変更があります**':'\n\n起動設定の変更はありません。';
  if(state.effective.ASTRAL_BACKUP_TTS==='1'&&state.running.ASTRAL_BACKUP_TTS!=='1')body+='\nDeveloper PortalでMessage Content Intentを有効にしてください。';
  const m=payload(review?'再起動を確認':'Botを再起動',body,{state:!d.supported||hint||['blocked','failed','restored'].includes(d.phase)?'warning':d.phase==='complete'&&!review?'success':'normal',components:[
    !d.supported?row(new ButtonBuilder().setLabel('切り替え手順を見る').setStyle(ButtonStyle.Link).setURL('https://github.com/astraldao/astral_discord/blob/main/docs/RESTART.md')):
    review?row(button(s,'start','再起動する',ButtonStyle.Primary),button(s,'cancel','再起動せず戻る')):
    busy||hint?row(button(s,'status','状態を確認',ButtonStyle.Primary)):row(button(s,'confirm','再起動を確認',ButtonStyle.Primary),button(s,'status','状態を更新')),
    d.phase==='blocked'||block==='reading'?row(adminHomeButton(),menuHomeButton()):row(adminSectionButton('operations'),adminHomeButton()),
  ]});
  for(const {label,key} of runtimeVariables){
    const current=runtimeValueLabel(key,state.running[key]),saved=runtimeValueLabel(key,state.effective[key]);
    m.embeds[0].addFields({name:label,value:current===saved?`**${current}** · 変更なし`:`稼働中 **${current}** → 次回 **${saved}**`,inline:true});
  }
  return {...m,attachments:[]};
}
export function createRestartController({guild,store,rpc,supported=false,beforeStart,blocker,now,access=async i=>{
  const [m,c]=await Promise.all([guild.members.fetch({user:i.user.id,force:true}),guild.channels.fetch(i.channelId,{force:true})]);
  return m.permissions.has(P.Administrator)&&!!c?.permissionsFor(m)?.has(P.ViewChannel);
}}){
  return createMaintenanceController({kind:'restart',beforeStart,blocker,now,access:async i=>{const allowed=await access(i);return allowed===true||allowed===undefined;},
    screen:(s,block)=>restartScreen(s,store,block),
    read:()=>supported?rpc.request('restart-status'):{supported:false,phase:'unavailable'},
    start:revision=>rpc.request('restart-start',revision),
    review(d){
      if(!supported||!d?.supported)throw new MaintenanceIssue('unsupported');
      if(active(d))throw new MaintenanceIssue('busy');
      return store.snapshot().revision;
    },
  });
}
