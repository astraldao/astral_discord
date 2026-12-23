import {ActionRowBuilder,ButtonBuilder,ButtonStyle,StringSelectMenuBuilder,PermissionFlagsBits as P,MessageFlags} from 'discord.js';
import {AdminSessions} from './admin.js';
import {runtimeVariables,runtimeValueLabel,projectRuntime,RuntimeChanged} from './runtime-env.js';
import {voiceThreads} from './voice-threads.js';
import {themed,acknowledgePrivate,adminSectionButton,adminFeatureButton,restartButton} from './ui.js';
const {payload}=themed('admin');
const row=(...c)=>new ActionRowBuilder().addComponents(...c);
const id=(s,action)=>`runtime:${s.id}:${s.turn}:${action}`;
const button=(s,action,label,style=ButtonStyle.Secondary)=>new ButtonBuilder().setCustomId(id(s,action)).setLabel(label).setStyle(style);
const tts='ASTRAL_BACKUP_TTS',threads='VOICEVOX_BACKUP_THREADS';
const source=(values,key)=>Object.hasOwn(values,key)?'固定':'自動';
const value=(values,key)=>runtimeValueLabel(key,values[key]);
const cap=(s,n)=>Number.isInteger(s.limit)&&s.limit>=1&&s.limit<=4?Math.min(s.limit,Number(n)):null;

function picker(s,item,state,next){
  const {key,label}=item,selected=next.values[key]??'auto';
  const options=item.choices.map(choice=>{
    const actual=cap(s,choice);
    const detail=key===tts?choice==='1'?'チャット読み上げを有効化':'バックアップ読み上げだけを停止':
      actual&&actual<Number(choice)?`現在のCPU割り当てでは${actual}スレッドで実行`:choice===item.default?'既定の上限':'CPU割り当てに合わせて制限';
    return {label:runtimeValueLabel(key,choice),value:choice,description:`${selected===choice?'選択中 · ':''}${detail}`};
  });
  options.push({label:'自動に戻す（外部設定・既定値）',value:'auto',description:`${selected==='auto'?'選択中 · ':''}現在の環境では${value(state.base,key)}`});
  return row(new StringSelectMenuBuilder().setCustomId(id(s,`choose:${key}`)).setPlaceholder(`${label} · ${value(next.effective,key)}`).addOptions(...options));
}
export function runtimeEnvScreen(s,store,note=''){
  const state=store.snapshot(),stage=s.stage,next=stage?projectRuntime(state,stage.changes):state;
  const notes={saved:'保存しました。',restored:'起動時の設定に戻しました。',unchanged:'保存済みの設定と同じです。'};
  const title=stage?.undo?'起動時に戻す内容を確認':stage?'起動設定の変更を確認':'ENV・起動設定';
  let description=stage?stage.undo?'**今回の起動後に保存した変更を取り消しますか？**\n固定と自動の選択も起動時に戻します。':
    `**${Object.keys(stage.changes).length}項目を変更しますか？**\n${next.pending?'「変更を保存」後にBotを再起動すると反映します。':'保存しても稼働中の値は変わりません。'}`:
    state.pending?'**再起動待ちの変更があります**\n保存済みの設定は再起動すると反映されます。':
    '**稼働中と次回起動の値は同じです**\n値を選んで、まとめて保存できます。';
  if(Object.hasOwn(notes,note))description=`${notes[note]}\n${description}`;
  const components=stage?.undo?[]:runtimeVariables.map(item=>picker(s,item,state,next));
  if(stage)components.push(row(button(s,'save',stage.undo?'起動時に戻す':'変更を保存',ButtonStyle.Primary),button(s,'cancel','変更せず戻る')));
  else{
    const actions=[...(state.pending?[restartButton().setStyle(ButtonStyle.Primary)]:[]),...(state.changed?[button(s,'restore','起動時に戻す')]:[])];
    if(actions.length)components.push(row(...actions));
    components.push(row(button(s,'refresh','状態を更新'),adminSectionButton('operations')));
  }
  const m=payload(title,description,{state:stage||state.pending?'warning':note==='saved'||note==='restored'?'success':'normal',components});
  for(const {label,key} of runtimeVariables){
    const changed=!!stage&&Object.hasOwn(stage.changes,key);
    let body=stage?`変更前 **${value(state.effective,key)}** · ${source(state.values,key)}\n${changed?`変更後 **${value(next.effective,key)}** · ${source(next.values,key)}`:'変更なし'}`:
      `稼働中 **${value(state.running,key)}**\n次回起動 **${value(state.effective,key)}** · ${source(state.values,key)}\n${key}`;
    if(changed&&stage.changes[key]===null&&!stage.undo)body+='\n外部設定・既定値に戻す';
    if(key===threads){
      const actual=cap(s,next.effective[key]);
      if(actual)body+=`\n今のCPUでの実行見込み **${actual}スレッド**`;
    }
    m.embeds[0].addFields({name:label,value:body,inline:!stage});
  }
  const enabling=next.effective[tts]==='1'&&state.running[tts]!=='1';
  const disabling=next.effective[tts]==='0'&&state.running[tts]==='1';
  if(!stage&&s.scenarioApi){
    const api=s.scenarioApi;
    m.embeds[0].addFields({name:'シナリオ検索 · OpenAI',value:[
      api.configured?api.online?'**設定あり** · 接続は未テストです。':'**外部処理を停止中** · 設定と使用量を確認してください。':'**未設定** · DBで対話できます。',
      '非公開の環境変数 OPENAI_API_KEY を変更したら、ホスト全体を再起動してください。',
      api.content?'相談スレッドでは通常の投稿で会話できます。':'相談スレッドでは先頭にBotをメンションしてください。',
    ].join('\n')});
  }
  const legend='「自動」は外部設定・既定値を使います。トークンは表示・編集しません。';
  if(enabling||disabling){
    const info=enabling?runtimeVariables[0].help:'OFFでも、起動時にDiscordで本文取得の許可を確認できれば、通常投稿のダイス判定とスレッド同期は使えます。';
    m.embeds[0].addFields({name:'再起動前の確認',value:info+(stage?'':'\n'+legend)});
  }
  else if(!stage)m.embeds[0].addFields({name:'設定の扱い',value:legend});
  return {...m,attachments:[]};
}

const warnings={
  access:'このチャンネルの閲覧権限と管理者権限を確認してください。サブではメイン側の管理者権限も必要です。',
  session:'この画面は終了しています。元のチャンネルで起動設定を開き直してください。',
  busy:'前の操作を処理中です。少し待ってから確認してください。',
  stale:'保存内容が変わりました。起動設定を開き直し、変更する値を選び直してください。',
  external:'起動設定ファイルが外部で変更されました。上書きを中止しました。Quaxlyで保存内容を確認してください。',
  failed:'起動設定の処理を完了できませんでした。画面を開き直して保存内容を確認してください。',
  saved:'設定は保存されました。画面を開き直して最新の内容を確認してください。',
};
class EnvIssue extends Error{}
const stop=key=>{throw new EnvIssue(key);};
function stageChanges(state,changes,undo=false){
  const changed=Object.fromEntries(Object.entries(changes).filter(([key,next])=>(state.values[key]??null)!==next));
  return Object.keys(changed).length?Object.freeze({revision:state.revision,changes:Object.freeze(changed),undo}):null;
}
export function createRuntimeEnvController({guild,store,scenarioApi,limit=()=>voiceThreads('4').threads,now,active=()=>true,access=async i=>{
  const [member,channel]=await Promise.all([guild.members.fetch({user:i.user.id,force:true}),guild.channels.fetch(i.channelId,{force:true})]);
  return member.permissions.has(P.Administrator)&&!!channel?.permissionsFor(member)?.has(P.ViewChannel);
}}){
  const sessions=new AdminSessions(now);
  function current(i,id,turn){
    let s;try{s=sessions.get(id,i.user.id);}catch{stop('session');}
    if(!active()||s.channelId!==i.channelId||turn!==undefined&&String(s.turn)!==turn)stop('session');
    return s;
  }
  async function check(i,s,turn){
    let allowed;try{allowed=await access(i);}catch{stop('access');}
    if(!allowed)stop('access');
    if(!active()||s&&current(i,s.id,turn)!==s)stop('session');
  }
  async function error(i,e,saved=false){
    const cause=e instanceof EnvIssue&&Object.hasOwn(warnings,e.message)?e.message:e instanceof RuntimeChanged?e.external?'external':'stale':'failed';
    const key=saved&&cause!=='access'&&cause!=='session'?'saved':cause;
    const components=key==='access'||key==='session'||key==='busy'?[]:[row(adminFeatureButton('open-runtime')),row(adminSectionButton('operations'))];
    const m={...payload('ENV・起動設定',warnings[key],{state:key==='saved'?'warning':'error',components}),attachments:[]};
    if((key==='session'||key==='busy')&&i.deferred&&i.followUp&&i.message?.flags?.has(MessageFlags.Ephemeral))await i.followUp({...m,flags:MessageFlags.Ephemeral});
    else if(i.deferred||i.replied)await i.editReply(m);
    else await i.reply({...m,flags:MessageFlags.Ephemeral});
  }
  function show(i,s,note=''){
    s.turn++;s.revision=store.snapshot().revision;
    const api=scenarioApi?.();
    if(api)s.scenarioApi={configured:api.configured===true,online:api.online===true,content:api.content===true};
    return i.editReply(runtimeEnvScreen(s,store,note));
  }
  return {sessions,async open(i){
    let s;
    try{
      await acknowledgePrivate(i);await check(i);
      if([...sessions.sessions.values()].some(other=>other.userId===i.user.id&&other.busy))stop('busy');
      s=sessions.create(i.user.id);Object.assign(s,{busy:true,channelId:i.channelId,turn:-1,limit:limit()});
      await show(i,s);
    }catch(e){await error(i,e);}finally{if(s)s.busy=false;}
  },async handle(i){
    let s,locked=false,saved=false;
    try{
      await acknowledgePrivate(i);
      const [prefix,id,turn,action,...args]=i.customId.split(':');
      if(prefix!=='runtime'||args.length!==(action==='choose'?1:0))stop('session');
      s=current(i,id,turn);
      if(s.busy)stop('busy');
      s.busy=true;locked=true;
      const prior=s.stage,revision=s.revision;
      const verify=async()=>{
        await check(i,s,turn);
        if(s.stage!==prior||s.revision!==revision)stop('session');
      };
      await verify();
      const state=store.snapshot();
      let note='';
      if(action==='refresh'||action==='cancel'){
        s.stage=null;s.limit=limit();
      }else{
        if(revision!==state.revision||prior&&prior.revision!==revision)stop('stale');
        if(action==='choose'){
          const key=args[0],item=runtimeVariables.find(d=>d.key===key),choice=i.values?.[0];
          if(!item||prior?.undo||!Array.isArray(i.values)||i.values.length!==1||choice!=='auto'&&!item.choices.includes(choice))stop('session');
          s.stage=stageChanges(state,{...prior?.changes,[key]:choice==='auto'?null:choice});
          if(!s.stage)note='unchanged';
        }else if(action==='restore'){
          if(prior||!state.changed)stop('session');
          s.stage=stageChanges(state,Object.fromEntries(runtimeVariables.map(({key})=>[key,state.original[key]??null])),true);
        }else if(action==='save'){
          if(!prior)stop('session');
          const result=await store.saveChanges(prior.changes,revision,verify);saved=true;
          s.stage=null;note=prior.undo?'restored':'saved';
          await check(i,s,turn);
          if(result.revision!==store.snapshot().revision)stop('stale');
        }else stop('session');
      }
      await show(i,s,note);
    }catch(e){await error(i,e,saved);}finally{if(locked)s.busy=false;}
  }};
}
