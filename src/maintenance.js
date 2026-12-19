import {ActionRowBuilder,ButtonBuilder,ButtonStyle,MessageFlags} from 'discord.js';
import {AdminSessions} from './admin.js';
import {themed,acknowledgePrivate,adminHomeButton,menuHomeButton} from './ui.js';

const {payload}=themed('admin');
const messages={
  access:'このチャンネルの閲覧権限と管理者権限を確認してください。サブではメイン側の管理者権限も必要です。',
  session:'この画面は終了しています。元のチャンネルで /admin から開き直してください。',
  busy:'前の操作を処理中です。完了後に状態を確認してください。',
  review:'確認内容が変わりました。もう一度、更新を確認してください。',
  settings:'起動設定が変わりました。変更内容を確認し直してください。',
  confirm:'確認画面から操作してください。',
  unsupported:'起動環境の切り替え手順を確認してください。',
  reading:'読み上げが進行中です。開始したサーバーの /menu → 読み上げ から停止した後に操作できます。',
  measuring:'処理速度を測定中です。測定を中断するか、完了までお待ちください。',
  active:'入室・ゲーム・サーバー連携などが進行中です。完了後に操作できます。',
  check:'更新情報を取得できませんでした。時間をおいて、もう一度確認してください。',
  status:'状態を取得できませんでした。少し待ってから状態を確認してください。',
  unknown:'**受付結果を確認できませんでした**\n処理が進んでいる可能性があります。まず「状態を確認」を押してください。再接続後は /admin から確認できます。',
};
export class MaintenanceIssue extends Error{
  constructor(key){super('Maintenance action unavailable');this.key=key;}
}
export function maintenanceHint(reason){return ['reading','measuring','active'].includes(reason)?messages[reason]:null;}
const issue=key=>{throw new MaintenanceIssue(key);};
const row=(...controls)=>new ActionRowBuilder().addComponents(...controls);

// Keep confirmation, permission and one-shot dispatch identical across both entry points.
export function createMaintenanceController({kind,access,read,screen,review,start,select,estimate,beforeStart=async()=>{},blocker=()=>null,now=Date.now}){
  const sessions=new AdminSessions(now),update=kind==='updates';
  const current=(i,id)=>{
    let s;try{s=sessions.get(id,i.user.id);}catch{issue('session');}
    if(s.channelId!==i.channelId)issue('session');
    return s;
  };
  async function check(i,s){
    let allowed;try{allowed=await access(i);}catch{issue('access');}
    if(!allowed)issue('access');
    if(s&&current(i,s.id)!==s)issue('session');
  }
  async function error(i,e,s,action,dispatched){
    let recover=false;
    if(s&&s.userId===i.user.id&&s.channelId===i.channelId)try{await check(i,s);recover=true;}catch{}
    const reason=e instanceof MaintenanceIssue&&Object.hasOwn(messages,e.key)?e.key:null;
    const key=dispatched&&recover?'unknown':reason??(action==='check'?'check':'status');
    const retry=update&&!dispatched&&key!=='status'&&key!=='busy';
    const controls=recover?[row(new ButtonBuilder().setCustomId(`${kind}:${s.id}:${s.turn}:${retry?'check':'status'}`).setStyle(ButtonStyle.Primary).setLabel(retry?'更新を確認し直す':'状態を確認'),key==='reading'?menuHomeButton():adminHomeButton())]:[];
    const m={...payload(update?'バージョン管理':'Botを再起動',messages[key],{state:dispatched?'warning':'error',components:controls}),attachments:[]};
    if((key==='session'||key==='busy')&&i.deferred&&i.followUp&&i.message?.flags?.has(MessageFlags.Ephemeral)){
      await i.followUp({...m,components:[],flags:MessageFlags.Ephemeral});return;
    }
    if(i.deferred||i.replied)await i.editReply(m);else await i.reply({...m,flags:MessageFlags.Ephemeral});
  }
  async function open(i){
    let s;
    try{
      await acknowledgePrivate(i);await check(i);
      if([...sessions.sessions.values()].some(other=>other.userId===i.user.id&&other.busy))issue('busy');
      s=sessions.create(i.user.id);Object.assign(s,{channelId:i.channelId,turn:0,busy:true,confirm:false});
      const data=await read('status');await check(i,s);s.data=data;
      await i.editReply(screen(s,blocker()));
    }catch(e){await error(i,e,s,'status',false);}finally{if(s)s.busy=false;}
  }
  async function handle(i){
    if(!update&&i.customId==='restart:open')return open(i);
    let s,action,locked=false,dispatched=false;
    try{
      await acknowledgePrivate(i);
      const [prefix,id,turn,verb,...extra]=i.customId.split(':');action=verb;
      if(prefix!==kind||extra.length)issue('session');
      s=current(i,id);
      if(s.busy)issue('busy');
      if(String(s.turn)!==turn)issue('session');
      s.busy=true;locked=true;await check(i,s);
      const fresh=()=>{if(s.turn.toString()!==turn||current(i,id)!==s)issue('session');};
      fresh();
      if(action==='start'){
        const target=s.target;
        const validate=()=>{
          fresh();
          if(!s.confirm||!target||s.target!==target)issue('confirm');
          if(review(s.data,s)!==target)issue(update?'review':'settings');
          const reason=blocker();if(reason)issue(reason);
        };
        validate();await beforeStart(i);await check(i,s);validate();
        // A timeout or a failed Discord edit cannot make this button reusable.
        s.confirm=false;s.target=null;s.turn++;dispatched=true;
        const data=await start(target);await check(i,s);s.data=data;
      }else if(action==='view'&&select){
        if(!select(i,s))issue('session');
        s.turn++;
      }else if(['status','cancel','confirm'].includes(action)||update&&action==='check'){
        const data=await read(action==='check'?'check':'status');
        await check(i,s);fresh();
        if(action==='check'){
          let capacity=null;try{capacity=await estimate(data);}catch{}
          await check(i,s);fresh();s.capacity=capacity;
        }
        if(action==='confirm'){const reason=blocker();if(reason)issue(reason);}
        const target=action==='confirm'?review(data,s):null;
        Object.assign(s,{data,confirm:!!target,target,turn:s.turn+1});
      }else issue('session');
      await i.editReply(screen(s,blocker()));
    }catch(e){await error(i,e,s,action,dispatched);}finally{if(locked)s.busy=false;}
  }
  return {sessions,open,handle};
}
