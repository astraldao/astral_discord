import {randomUUID} from 'node:crypto';
import {ActionRowBuilder,ButtonBuilder,ButtonStyle,StringSelectMenuBuilder} from 'discord.js';
import {themed,adminHomeButton,menuHomeButton} from './ui.js';
import {defaultShortcuts,sameShortcuts,shortcutActions} from './shortcuts.js';

const row=(...items)=>new ActionRowBuilder().addComponents(...items);
const button=(id,label,style=ButtonStyle.Secondary)=>new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);
export const editShortcutsButton=scope=>button(`${scope}:buttons`,'ボタン配置');
const layoutKey=/^(menu|admin):buttons:([a-f0-9]{16}):(\d{1,6}):(slot[0-2]|save|default|back)$/u;
export function isShortcutControl(scope,customId){
  return customId===`${scope}:buttons`||customId?.match(layoutKey)?.[1]===scope;
}
export function shortcutScreen(scope,s){
  const {payload}=themed(scope),actions=shortcutActions[scope],label=value=>actions.find(d=>d.value===value).label;
  const id=action=>`${scope}:buttons:${s.id}:${s.turn}:${action}`;
  const shown=s.draft.length?s.draft:s.standard,changed=!sameShortcuts(s.draft,s.original);
  const slots=Array.from({length:Math.min(shown.length+1,3)},(_,index)=>{
    const current=shown[index],choices=actions.map(item=>({...item,...(shown.includes(item.value)?{description:`${shown.indexOf(item.value)+1}番目に配置中 · ${item.description}`}:{})}));
    if(current&&shown.length>1)choices.push({label:'このボタンを外す',value:'remove',description:'残りのボタンは左に詰めます'});
    return row(new StringSelectMenuBuilder().setCustomId(id(`slot${index}`)).setPlaceholder(`${index+1}番目　${current?label(current):'ボタンを追加'}`).addOptions(...choices));
  });
  return {...payload(`${scope==='admin'?'管理メニュー':'メニュー'} / ボタン配置`,
    `**${s.draft.length?'自分の配置':'標準の配置'}**　${shown.map(label).join(' ・ ')}\n\n先頭に置く機能を最大3つ選びます。配置済みの機能を選ぶと位置が入れ替わります。\nこのサーバーで自分だけに反映されます。${changed?'\n\n**未保存**　「配置を保存」で確定します。':''}`,
    {components:[...slots,row(button(id('save'),'配置を保存',ButtonStyle.Primary).setDisabled(!changed),
      button(id('default'),'標準に戻す').setDisabled(!s.draft.length),button(id('back'),'戻る'))]}),attachments:[]};
}

// This editor has its own lifetime. Its controls can change only the layout,
// never invoke one of the features displayed in a slot.
export function createShortcutEditor({scope,store,access,options=()=>({}),now=()=>Date.now()}){
  const sessions=new Map(),actions=shortcutActions[scope];
  const valid=(i,s)=>s&&sessions.get(i.user.id)===s&&s.channelId===i.channelId&&s.expires>now();
  function leave(i){const s=sessions.get(i.user.id);if(!s?.busy)sessions.delete(i.user.id);}
  function notice(description,state='warning'){
    return {...themed(scope).payload('ボタン配置',description,{state,components:[row(scope==='admin'?adminHomeButton():menuHomeButton())]}),attachments:[]};
  }
  return {leave,async handle(i){
    const slot=/:slot[0-2]$/u.test(i.customId);
    if(slot&&i.isStringSelectMenu?.()===false||!slot&&i.isButton?.()===false)return notice('新しい配置画面から選び直してください。');
    if(!store)return notice('現在、ボタン配置を変更できません。標準のメニューをお使いください。');
    const current=sessions.get(i.user.id);
    if(current?.busy)return notice('配置を保存中です。完了後にメニューを開いてください。');
    if(i.customId===`${scope}:buttons`){
      for(const [id,s] of sessions)if(!s.busy&&s.expires<=now())sessions.delete(id);
      if(!current&&sessions.size>=200)return notice('配置の編集中の人が多いため、少し待ってからお試しください。');
      const original=store.get(i.user.id,scope);
      const s={id:randomUUID().replaceAll('-','').slice(0,16),channelId:i.channelId,expires:now()+600000,turn:0,original,draft:[...original],standard:defaultShortcuts(scope,options(i))};
      sessions.set(i.user.id,s);
      return shortcutScreen(scope,s);
    }
    const parts=i.customId?.match(layoutKey),s=current;
    if(!parts||parts[1]!==scope||!valid(i,s)||parts[2]!==s.id||parts[3]!==String(s.turn))return notice('この配置画面は終了しています。メニューから開き直してください。');
    const action=parts[4];
    if(action==='save'&&i.values!==undefined)return notice('保存ボタンから操作してください。');
    if(action==='back'){leave(i);return {home:true};}
    if(action==='save'){
      if(sameShortcuts(s.draft,s.original))return shortcutScreen(scope,s);
      s.busy=true;
      try{
        await store.set(i.user.id,scope,s.draft,s.original,async()=>{
          if(!valid(i,s)||!await access(i)||!valid(i,s))throw new Error('画面または権限が変わりました。');
        });
      }catch{return notice('配置を保存できませんでした。現在の権限と最新の配置を確認し、もう一度お試しください。','error');}
      finally{sessions.delete(i.user.id);}
      return {home:true,saved:true};
    }
    if(action==='default')s.draft=[];
    else{
      const index=Number(action.at(-1)),items=[...(s.draft.length?s.draft:s.standard)],value=i.values?.[0];
      if(!Array.isArray(i.values)||i.values.length!==1||index>items.length)return notice('最新の配置画面から選び直してください。');
      if(value==='remove'&&items[index]&&items.length>1)items.splice(index,1);
      else if(actions.some(item=>item.value===value)){
        const other=items.indexOf(value);
        if(other<0)items[index]=value;
        else if(items[index])[items[index],items[other]]=[items[other],items[index]];
        else return shortcutScreen(scope,s);
      }else return notice('一覧にある機能を選んでください。');
      if(!sameShortcuts(items,s.draft.length?s.draft:s.standard))s.draft=items;
    }
    s.turn++;return shortcutScreen(scope,s);
  }};
}
