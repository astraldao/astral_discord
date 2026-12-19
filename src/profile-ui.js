import {ActionRowBuilder,ButtonBuilder,ButtonStyle,ModalBuilder,TextInputBuilder,TextInputStyle,MessageFlags,PermissionFlagsBits as P} from 'discord.js';
import {randomUUID} from 'node:crypto';
import {AdminSessions} from './admin.js';
import {themed,text,personalReadingButton,menuHomeButton,acknowledgePrivate} from './ui.js';
import {announcementText} from './speech.js';
import {PersonalReadingError} from './personal-readings.js';

const {payload}=themed('voice');
const row=(...c)=>new ActionRowBuilder().addComponents(...c);
const button=(s,a,label,style=ButtonStyle.Secondary)=>new ButtonBuilder().setCustomId(`profile:${s.id}:${a}`).setLabel(label).setStyle(style);
const token=()=>randomUUID().slice(0,12);
const home=s=>{
  s.view='home';
  delete s.formToken;delete s.expected;delete s.deleteToken;delete s.deleteExpected;
};
export function profileScreen(s,current,note=''){
  const deleting=s.view==='delete';
  const controls=deleting?
    [row(button(s,`confirm-delete:${s.deleteToken}`,'自動に戻す',ButtonStyle.Danger),button(s,'home','解除せず戻る'))]:
    [row(button(s,'form',current?'読み方を修正':'読み方を登録',ButtonStyle.Primary),...(current?[button(s,'delete','登録を解除')]:[])),
      row(new ButtonBuilder().setCustomId('vc:open').setLabel('入室先を選ぶ').setStyle(ButtonStyle.Secondary),menuHomeButton())];
  const description=deleting?'**登録した読み方を解除しますか？**\n次の入室告知から、名前を辞書で自動的に読みます。':
    note||'このサーバーでの入室告知に使います。表示名や他の人の読み方は変わりません。';
  const m={...payload(deleting?'自分の読み方を解除':'自分の読み方',description,{state:deleting?'warning':note?'success':'normal',components:controls}),attachments:[]};
  m.embeds[0].addFields(
    {name:'登録した読み方',value:current??'自動で読む'},
    {name:deleting?'解除前の告知':'次の入室告知',value:text(announcementText(s.name,s.words??[],current))});
  if(deleting)m.embeds[0].addFields({name:'解除後の告知',value:text(announcementText(s.name,s.words??[]))});
  return m;
}

export function createProfileController({store,guild,words=()=>[],access=async i=>{
  const [member,channel]=await Promise.all([guild.members.fetch({user:i.user.id,force:true}),guild.channels.fetch(i.channelId,{force:true})]);
  if(!channel?.permissionsFor(member)?.has(P.ViewChannel))throw new PersonalReadingError('このチャンネルの閲覧権限がありません。');
  return member;
}}){
  const sessions=new AdminSessions();
  const get=(id,user)=>{
    try{return sessions.get(id,user);}
    catch{throw new PersonalReadingError('この画面は終了しています。メニューの「自分の読み方」から開き直してください。');}
  };
  async function authorizeSession(i,s){
    const member=await access(i);
    if(get(s.id,i.user.id)!==s||s.originChannelId!==i.channelId)throw new PersonalReadingError('元の有効な画面から操作してください。');
    s.name=member.displayName;s.words=words();
  }
  async function handle(i,opening=false){
    let s,locked=false;
    try{
      const [,id,action,key,extra]=opening?['profile','open']:i.customId.split(':');
      if(!store)throw new PersonalReadingError('保存データを確認できないため、読み方の変更を停止しています。管理者に復旧を依頼してください。');
      if(id==='open'){
        await acknowledgePrivate(i);
        const member=await access(i);
        if([...sessions.sessions.values()].some(value=>value.userId===i.user.id&&value.busy))throw new PersonalReadingError('前の操作を処理中です。');
        s=sessions.create(i.user.id);s.name=member.displayName;s.words=words();s.originChannelId=i.channelId;
        await i.editReply(profileScreen(s,store.get(s.userId)));return;
      }
      s=get(id,i.user.id);
      if(s.originChannelId!==i.channelId)throw new PersonalReadingError('元のチャンネルから操作してください。');
      if(s.busy)throw new PersonalReadingError('前の操作を処理中です。');
      if(extra!==undefined||key!==undefined&&!['submit','confirm-delete'].includes(action))throw new PersonalReadingError('最新の画面から操作してください。');
      s.busy=true;locked=true;
      if(action==='form'){
        await authorizeSession(i,s);home(s);s.formToken=token();s.expected=store.get(s.userId);
        const field=new TextInputBuilder().setCustomId('reading').setLabel('自分の名前の読み方（かな・長音40文字以内）').setStyle(TextInputStyle.Short).setMaxLength(40).setRequired(true).setPlaceholder('例：あすとらる');
        if(s.draft??s.expected)field.setValue(s.draft??s.expected);
        await i.showModal(new ModalBuilder().setCustomId(`profile:${s.id}:submit:${s.formToken}`).setTitle(s.expected?'読み方を修正':'読み方を登録').addComponents(row(field)));return;
      }
      await acknowledgePrivate(i);
      await authorizeSession(i,s);
      let note='';
      if(action==='submit'||action==='confirm-delete'){
        const deleting=action==='confirm-delete';
        const valid=()=>{
          if(deleting){
            if(s.view!=='delete'||!s.deleteExpected||!key||s.deleteToken!==key)throw new PersonalReadingError('最新の解除確認画面から操作してください。');
          }else if(!key||key!==s.formToken)throw new PersonalReadingError('最新の入力フォームから操作してください。');
        };
        valid();
        const value=deleting?null:i.fields.getTextInputValue('reading');
        if(!deleting)s.draft=String(value).slice(0,40);
        try{
          await store.set(s.userId,value,deleting?s.deleteExpected:s.expected,async()=>{await authorizeSession(i,s);valid();});
        }finally{home(s);}
        delete s.draft;
        note=deleting?'✓ 自動の読み方に戻しました。':'✓ 読み方を保存しました。次の入室告知から反映します。';
      }else if(action==='delete'){
        home(s);delete s.draft;s.deleteExpected=store.get(s.userId);
        if(!s.deleteExpected)throw new PersonalReadingError('読み方は未登録です。');
        s.view='delete';s.deleteToken=token();
      }else if(action==='home'){home(s);delete s.draft;}
      else throw new PersonalReadingError('不明な操作です。');
      if(note)await authorizeSession(i,s);
      await i.editReply(profileScreen(s,store.get(s.userId),note));
    }catch(e){
      const recovery=locked&&s?[row(button(s,'form','入力を修正'),button(s,'home','自分の読み方へ'))]:[personalReadingButton().addComponents(menuHomeButton())];
      const description=e instanceof PersonalReadingError?e.message:'読み方の状態を確認できません。権限を確認し、画面を開き直して登録内容を確認してください。';
      const message={...payload('自分の読み方',description,{state:'error',components:recovery}),attachments:[]};
      if(i.deferred||i.replied)await i.editReply(message);else await i.reply({...message,flags:MessageFlags.Ephemeral});
    }finally{if(locked)s.busy=false;}
  }
  return {sessions,open:i=>handle(i,true),handle};
}
