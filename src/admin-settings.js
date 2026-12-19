import {createHash,randomUUID} from 'node:crypto';
import {ChannelType,PermissionFlagsBits as P} from 'discord.js';
import {validateSettings} from './settings.js';
import {text} from './ui.js';
export class AdminError extends Error{}

export function changeSettings(c,action,value) {
  if(action==='lobby') {
    if(c.targetIds.includes(value))throw new AdminError('行き先から削除してからロビーに設定してください。');
    c.lobbyId=value;
  } else if((action==='add'||action==='remove')&&Array.isArray(value)){
    const ids=targetSelection(action,value,c);
    const next=structuredClone(c);
    for(const id of ids)changeSettings(next,action,id);
    c.targetIds=next.targetIds;
  } else if(action==='add') {
    if(value===c.lobbyId)throw new AdminError('ロビーを行き先にはできません。');
    if(c.targetIds.includes(value))throw new AdminError('そのVCはすでに登録されています。');
    c.targetIds.push(value);
  } else if(action==='remove') {
    if(!c.targetIds.includes(value))throw new AdminError('そのVCは登録されていません。');
    c.targetIds=c.targetIds.filter(id=>id!==value);
  } else if(action==='seconds' || action==='volume') {
    if(!/^\d+$/.test(value))throw new AdminError('整数を入力してください。待機は3〜15秒、音量は10〜60%です。');
    c[action]=Number(value);
  } else if(action==='voice' || action==='enforce'||action==='chatDice')c[action]=value;
  else if(action==='word-add' || action==='word-remove' || action==='word-edit') {
    const surface=String(value.surface).normalize('NFKC').trim();
    if(!surface || surface.length>32 || !/^[\p{L}\p{N} ー]+$/u.test(surface))throw new AdminError('単語は32文字以内の文字・数字・空白で入力してください。');
    if(action==='word-remove' && !(c.words??[]).some(w=>w.surface.toLowerCase()===surface.toLowerCase()))throw new AdminError('その読み方は登録されていません。');
    let index=(c.words??[]).findIndex(w=>w.surface.toLowerCase()===surface.toLowerCase());
    if(action==='word-edit'){
      index=c.words.findIndex(w=>w.surface===value.previousSurface);
      if(!(c.words??[]).some(w=>w.surface===value.previousSurface))throw new AdminError('読み方が変更されました。選び直してください。');
      if(c.words.some(w=>w.surface!==value.previousSurface && w.surface.toLowerCase()===surface.toLowerCase()))throw new AdminError('同じ単語が別の登録で使われています。別の単語にしてください。');
      c.words=c.words.filter(w=>w.surface!==value.previousSurface);
    }
    c.words=(c.words??[]).filter(w=>w.surface.toLowerCase()!==surface.toLowerCase());
    if(action==='word-add' || action==='word-edit') {
      const reading=String(value.reading).normalize('NFKC').trim().replace(/[ぁ-ゖ]/g,ch=>String.fromCharCode(ch.charCodeAt(0)+0x60));
      if(!/^[ァ-ヴー]+$/.test(reading) || reading.length>40)throw new AdminError('読みは40文字以内のひらがな・カタカナ・長音で入力してください。');
      c.words.splice(index<0?c.words.length:index,0,{surface,reading});
    }
  } else throw new AdminError('不明な設定操作です。');
  validateSettings(c);
}
export const on=value=>value?'ON':'OFF';
export function settingChangeDescription(before,action,value){
  const after=structuredClone(before);changeSettings(after,action,value);
  const arrow=(label,a,b)=>`**${label}** ${a} → ${b}`;
  if(action==='lobby')return arrow('ロビーVC',before.lobbyId?`<#${before.lobbyId}>`:'未設定',`<#${after.lobbyId}>`);
  if(['add','remove'].includes(action))return `${arrow('入室先VC',`${before.targetIds.length}件`,`${after.targetIds.length}件`)}\n対象 ${asList(value).map(id=>`<#${id}>`).join(` ・ `)}`;
  if(action==='seconds'||action==='volume')return arrow(action==='seconds'?'待機時間':'音量',`${before[action]}${action==='seconds'?'秒':'%'}`,`${after[action]}${action==='seconds'?'秒':'%'}`);
  if(action==='voice')return arrow('音声告知',on(before.voice),on(after.voice));
  if(action==='chatDice')return arrow('チャットダイス',on(before.chatDice!==false),on(after.chatDice!==false));
  if(action==='enforce')return arrow('直接入室',before.enforce?'ロビーへ戻す':'許可',after.enforce?'ロビーへ戻す':'許可');
  const surface=String(value.surface).normalize('NFKC').trim(),old=(before.words??[]).find(w=>action==='word-edit'?w.surface===value.previousSurface:w.surface.toLowerCase()===surface.toLowerCase()),next=(after.words??[]).find(w=>w.surface.toLowerCase()===surface.toLowerCase());
  return `${arrow('読み方',old?`${text(old.surface)}：${text(old.reading)}`:'未登録',next?`${text(next.surface)}：${text(next.reading)}`:'登録を解除')}\n次の入室告知から反映します。`;
}

export const batchSize=10,pageSize=12;
const asList=value=>Array.isArray(value)?value:[value];
export const issueId=()=>randomUUID().replaceAll('-','').slice(0,16);
export const settingsStamp=c=>createHash('sha256').update(JSON.stringify(c)).digest('base64url');
const views={
  'vc-options':'vc','form-seconds':'vc','toggle-enforce':'vc','form-volume':'audio','toggle-voice':'audio',
  'word-edit':'words','word-remove':'words','form-new-word':'words','form-word':'words',
  'toggle-dice':'overview','install-panel':'panel',add:'pick-add',remove:'pick-remove',lobby:'pick-lobby',
};
const editViews=new Set(Object.values(views));
const stale=()=>new AdminError('この設定画面は古くなりました。最新の画面から選び直してください。');
export function clearSetting(s){
  s.stage=null;
  for(const name of ['formDraft','wordEditSurface','settingModal','settingControl'])delete s[name];
}
export function settingView(s,c){
  delete s.settingControl;delete s.settingModal;
  if(!s.stage&&editViews.has(s.view))s.settingControl={token:issueId(),view:s.view,base:settingsStamp(c)};
}
export function settingId(s,action){
  const key=Object.hasOwn(views,action)?s.settingControl?.token:['save','discard'].includes(action)?s.stage?.token:undefined;
  return `admin:${s.id}:${action}${key?':'+key:''}`;
}
export function checkControl(s,action,token,c){
  if(['save','discard'].includes(action)){
    if(!token||s.stage?.token!==token)throw stale();
  }else if(Object.hasOwn(views,action)){
    if(!token||s.stage||s.settingControl?.token!==token||s.settingControl.view!==s.view||views[action]!==s.view||s.settingControl.base!==settingsStamp(c))throw stale();
    return s.settingControl.base;
  }else if(['submit-seconds','submit-word','submit-volume'].includes(action)){
    const form=s.settingModal;
    if(!token||s.stage||form?.token!==token||form.kind!==action.slice(7)||form.view!==s.view||form.base!==settingsStamp(c)||form.previousSurface!==s.wordEditSurface)throw stale();
    delete s.settingModal;
    return form.base;
  }else if(s.stage&&action!=='home'&&action!=='category'&&!action.startsWith('nav-'))throw stale();
}
export function targetSelection(action,values,c,page){
  const maximum=action==='lobby'?1:batchSize;
  if(!Array.isArray(values)||!values.length||values.length>maximum||new Set(values).size!==values.length||values.some(id=>typeof id!=='string'||!/^\d{17,20}$/u.test(id)))throw new AdminError(`VCを1〜${maximum}件選び直してください。`);
  if(action==='add'){
    if(c.targetIds.length+values.length>125)throw new AdminError(`入室先はあと${125-c.targetIds.length}件まで追加できます。`);
    if(values.includes(c.lobbyId)||values.some(id=>c.targetIds.includes(id)))throw new AdminError('ロビーと登録済みのVCを外して選び直してください。変更はありません。');
  }
  if(action==='remove'&&page!==undefined){
    const shown=c.targetIds.slice(page*pageSize,(page+1)*pageSize);
    if(values.some(id=>!shown.includes(id)))throw stale();
  }
  return [...values];
}
const canCancel=stage=>!['add','chatDice','enforce'].includes(stage.action);
export function entryAffected(stage,channelId){
  return canCancel(stage)&&(stage.action!=='remove'||asList(stage.value).includes(channelId));
}
function review(stage,reservations){
  stage.token=issueId();stage.tickets=reservations(stage);
  const detail=stage.action==='remove'?'登録だけを解除します。DiscordのVCは残ります。':
    stage.action==='lobby'?'ロビーを変更したら、新しいロビーで入室パネルを設置してください。':stage.action==='enforce'?stage.value?'次の直接入室から、登録したVCへ直行した人をロビーへ戻します。':'入室先へ直接参加できるようになります。現在の予約はそのままです。':'';
  stage.description=[stage.changeDescription,detail,stage.tickets.length?`⚠ 保存すると入室予約 **${stage.tickets.length}件** が取り消されます。`:'取り消される入室予約はありません。'].filter(Boolean).join('\n\n');
}
class MoreReservations extends Error{}
export function createSettingChanges({settings,guild,sessions,access,refreshPanel,changed=()=>{},pendingCount=()=>0,pendingTickets,blockEntries}){
  const reservations=stage=>canCancel(stage)?(pendingTickets?.(stage)??Array.from({length:pendingCount()},(_,i)=>i)):[];
  async function channels({action,value}){
    if(action!=='add'&&action!=='lobby')return;
    const ids=asList(value);
    const [bot,found]=await Promise.all([
      guild.members.fetchMe({force:true}),
      ids.length>1?guild.channels.fetch():guild.channels.fetch(ids[0],{force:true}),
    ]);
    const bits=[P.ViewChannel,P.Connect,P.MoveMembers,P.SendMessages,P.EmbedLinks];
    if(action==='lobby')bits.push(P.ReadMessageHistory);
    if(action==='add'&&settings.get().voice)bits.push(P.Speak);
    const missing=ids.filter(id=>{
      const channel=ids.length>1?found?.get(id):found;
      return !bot||channel?.type!==ChannelType.GuildVoice||channel.id!==id||channel.guildId!==guild.id||!channel.permissionsFor(bot)?.has(bits);
    });
    if(missing.length)throw new AdminError(`通常のVCとBotの閲覧・接続・移動・送信・埋め込み権限を確認してください。${action==='lobby'?'ロビーには履歴も必要です。':settings.get().voice?'音声告知には発言も必要です。':''}\n対象 ${missing.map(id=>`<#${id}>`).join(' ・ ')}\n変更はありません。`);
  }
  function current(s,i,stage){
    if(sessions.get(s.id,i.user.id)!==s||s.originChannelId&&s.originChannelId!==i.channelId||s.stage!==stage||stage.base!==settingsStamp(settings.get()))throw stale();
    if(reservations(stage).some(key=>!stage.tickets.includes(key)))throw new MoreReservations();
  }
  async function save(s,i){
    const stage=s.stage;
    if(!stage)throw stale();
    let release;
    try{
      await settings.update(c=>{
        current(s,i,stage);
        if(settingsStamp(c)!==stage.base)throw stale();
        changeSettings(c,stage.action,stage.value);
      },async()=>{
        await channels(stage);
        if(!await access(i))throw new AdminError('管理者権限がありません。');
        current(s,i,stage);
      },()=>{
        current(s,i,stage);
        if(canCancel(stage))release=blockEntries?.(stage);
      });
      clearSetting(s);if(canCancel(stage))changed(stage);
    }catch(error){
      if(error instanceof MoreReservations){
        review(stage,reservations);
        return '入室予約が変わったため保存を止めました。対象を確認してください。';
      }
      throw error;
    }finally{release?.();}
    let note=`✓ 設定を保存しました。再起動は不要です。\n${stage.changeDescription}`;
    if(stage.action==='lobby')note+='\n新しいロビーで入室パネルを設置してください。';
    if(['voice','seconds'].includes(stage.action)&&settings.get().panel){
      try{if((await refreshPanel())?.failed)throw new Error();}catch{note+='\n「入室パネル」から設置先を確認してください。';}
    }
    return note;
  }
  async function choose(s,i,c,action,value){
    const next=structuredClone(c);changeSettings(next,action,value);
    const base=settingsStamp(c);
    if(base===settingsStamp(next)){clearSetting(s);return '現在の設定と同じです。変更はありません。';}
    const stage={action,value,base,changeDescription:settingChangeDescription(c,action,value)};
    review(stage,reservations);
    const confirm=stage.tickets.length||['lobby','remove','word-remove','enforce'].includes(action)||Array.isArray(value)&&value.length>1;
    if(confirm){
      await channels(stage);
      if(!await access(i)||sessions.get(s.id,i.user.id)!==s||settingsStamp(settings.get())!==base)throw stale();
      review(stage,reservations);
    }
    s.stage=stage;
    delete s.settingModal;delete s.settingControl;
    return confirm?'':save(s,i);
  }
  return {choose,save};
}
