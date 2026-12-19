import {ActionRowBuilder,ButtonBuilder,ButtonStyle,StringSelectMenuBuilder} from 'discord.js';
import {validSha,REPOSITORY} from '../scripts/auto-update.js';
import {themed,text,adminHomeButton,menuHomeButton} from './ui.js';
import {createMaintenanceController,maintenanceHint,MaintenanceIssue} from './maintenance.js';
import {updateCapacityFields,updateCapacityWarning} from './update-capacity.js';
const {payload}=themed('admin');
const row=(...buttons)=>new ActionRowBuilder().addComponents(...buttons);
const button=(s,action,label,style=ButtonStyle.Secondary)=>new ButtonBuilder().setCustomId(`updates:${s.id}:${s.turn}:${action}`).setLabel(label).setStyle(style);
export const versionViews={summary:'概要',capacity:'容量の内訳',steps:'更新の流れ・注意点'};
const github=`https://github.com/${REPOSITORY}`;
const validVersion=v=>typeof v==='string'&&v.length<=64&&/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(v);
const version=v=>validVersion(v)?`v${text(v)}`:'未確認';
const identity=v=>`**${version(v.version)}**${validSha(v.sha)?`\n${v.sha.slice(0,7)}`:''}`;
const active=d=>d.checking||['preparing','switching'].includes(d.phase);
const candidate=d=>d.supported&&validSha(d.latest?.sha)&&validVersion(d.latest?.version)&&d.latest.sha!==d.current.sha;
function status(s,hint){
  const d=s.data,latest=d.latest;
  if(d.checking)return '**更新を確認中です**\n完了後に進行状況を確認してください。';
  if(active(d))return `**${d.phase==='preparing'?'新版を取得・検証中':'切り替え中'}**\n更新中はdnd（取り込み中）です。再接続後に /admin で稼働版を確認できます。`;
  if(d.expired)return '**確認から10分経過しました**\n更新を再確認してください。';
  if(!latest&&!['blocked','failed'].includes(d.phase))return '**まず更新を確認してください**\n管理者が操作したときだけGitHubを確認します。';
  if(latest&&!candidate(d))return latest.sha===d.current.sha?'**確認した最新版で稼働中**':'**更新情報を取得できません**\n更新を再確認してください。';
  let result=s.confirm&&!hint?'**この版に更新しますか？**\n取得・検証後にBotを再接続します。進行中の操作があると更新を見送ります。':
    d.phase==='blocked'?'**前回は更新を見送りました**\n読み上げ・入室・ゲームの進行状況を確認してください。':
    d.phase==='failed'?'**前回の更新を完了できませんでした**\n稼働版と空き容量を確認してください。':'**新しい更新があります**';
  if(latest&&d.current.failed===latest.sha)result+='\nこの版への切り替えに失敗し、前の版に戻りました。';
  if(hint)result+=`\n${hint}`;
  return result;
}
export function versionScreen(s,block=null){
  const view=Object.hasOwn(versionViews,s.versionView)?s.versionView:'summary',d=s.data,{current,latest}=d,busy=active(d),available=candidate(d)&&!d.expired,hint=maintenanceHint(block);
  const navigation=row(adminHomeButton(),...(d.phase==='blocked'||block==='reading'?[menuHomeButton()]:[]));
  if(!d.supported){
    const m=payload('バージョン管理','**初回の切り替えが必要です**\nQuaxlyのStartup Commandから一度再導入すると、この画面で更新できるようになります。',{state:'warning',components:[row(new ButtonBuilder().setLabel('導入手順を見る').setStyle(ButtonStyle.Link).setURL(`${github}#quaxlyでgithubから導入更新`)),navigation]});
    m.embeds[0].addFields({name:'現在のバージョン',value:version(current.version)});return m;
  }
  const spaceWarning=updateCapacityWarning(s),review=s.confirm&&available&&!busy&&!hint;
  let body=`${spaceWarning?`**空き容量の確認が必要です**\n${spaceWarning}\n\n`:''}${status(s,hint)}`;
  if(validSha(latest?.sha)){
    const diff=validSha(current.sha)&&current.sha!==latest.sha?`[全変更を見る](${github}/compare/${current.sha}...${latest.sha}) · `:'';
    body+=`\n${diff}[対象のコミット](${github}/commit/${latest.sha})`;
  }
  if(Number.isSafeInteger(d.checkedAt)&&d.checkedAt>0&&d.checkedAt<8640000000000000){
    const seconds=Math.floor(d.checkedAt/1000);
    body+=`\n最終確認 <t:${seconds}:R>${available&&!busy?` · 期限 <t:${seconds+600}:T>`:''}`;
  }
  if(view==='capacity')body+=available?'\n\n取得する容量と、更新のために追加で使う保存容量を分けて表示します。確認時点の目安です。':'\n\n容量の見積もりは、異なる版への更新候補があるときに確認できます。';
  if(view==='steps')body+='\n\n**1. 更新を確認**\n現在の版からの全変更と容量を確認します。確認結果は30秒間再利用します。\n**2. 更新内容を確認 → この版に更新する**\n確認から10分以内に実行できます。取得・検証中はdndになります。\n**3. 再接続後に確認**\n/admin で稼働版を確認してください。旧版も復旧用に保持します。自動更新は行いません。';
  const controls=review?row(button(s,'start','この版に更新する',ButtonStyle.Primary),button(s,'cancel','変更せず戻る')):busy||hint&&available?row(button(s,'status','進行状況を確認',ButtonStyle.Primary)):row(...(available?[button(s,'confirm','更新内容を確認',ButtonStyle.Primary)]:[]),button(s,'check',latest?'更新を再確認':'更新を確認',available?ButtonStyle.Secondary:ButtonStyle.Primary));
  const state=d.phase==='failed'?'error':d.expired||d.phase==='blocked'||spaceWarning||hint?'warning':latest&&latest.sha===current.sha&&!busy?'success':'normal';
  const m=payload(review?'更新内容を確認':`バージョン管理 / ${versionViews[view]}`,body,{state,components:[
    row(new StringSelectMenuBuilder().setCustomId(`updates:${s.id}:${s.turn}:view`).setPlaceholder('表示を切り替える').addOptions(Object.entries(versionViews).map(([value,label])=>({value,label,default:value===view})))),controls,navigation]});
  m.embeds[0].addFields({name:'現在のバージョン',value:identity(current),inline:true},{name:'確認した最新版',value:latest?identity(latest):'未確認',inline:true},...(view==='steps'?[]:updateCapacityFields(s,{compact:view!=='capacity'})));
  return m;
}
export function createVersionController({updater,access,beforeStart,blocker,estimateCapacity=async()=>null,now}){
  return createMaintenanceController({kind:'updates',access,beforeStart,blocker,now,screen:versionScreen,estimate:estimateCapacity,
    read:action=>updater.request(action),start:sha=>updater.request('start',sha),
    select(i,s){
      if(i.values?.length!==1||!Object.hasOwn(versionViews,i.values[0]))return false;
      s.versionView=i.values[0];return true;
    },
    review(d,s){
      if(!candidate(d)||d.expired||active(d)||s.data?.latest?.sha!==d.latest.sha||s.data?.current?.sha!==d.current.sha)throw new MaintenanceIssue('review');
      return d.latest.sha;
    },
  });
}
