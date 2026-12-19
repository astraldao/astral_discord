import {randomUUID} from 'node:crypto';
import {open,mkdir,rename,unlink,writeFile} from 'node:fs/promises';
import {dirname} from 'node:path';
import {adminDestinations} from './admin-navigation.js';
import {menuDestinations} from './menu-catalog.js';

const maxUsers=2000,maxBytes=512*1024;
const userId=id=>typeof id==='string'&&/^\d{17,20}$/u.test(id);
export const shortcutActions={
  menu:Object.entries(menuDestinations).map(([value,item])=>({value,label:item.label,description:item.summary})),
  admin:adminDestinations.map(d=>({value:d.action,label:d.label,description:d.description})),
};
const valid=(scope,items)=>typeof scope==='string'&&Object.hasOwn(shortcutActions,scope)&&Array.isArray(items)&&items.length<=3&&new Set(items).size===items.length&&
  items.every(value=>shortcutActions[scope].some(item=>item.value===value));
export const sameShortcuts=(a,b)=>a.length===b.length&&a.every((value,index)=>value===b[index]);
export function defaultShortcuts(scope,{readingEnabled=false,setup=false}={}){
  return scope==='admin'?[setup?'nav-vc':'open-schedule','open-updates','diagnose']:['vc','calendar',...(readingEnabled?['read']:[])];
}
export function homeShortcuts(scope,items,options){
  return valid(scope,items)&&items.length?[...items]:defaultShortcuts(scope,options);
}

// Reserve space for three buttons and their padding at phone width. Keep
// full names in the picker and shorten only as many labels as needed.
const shortNames={'VC設定をはじめる':'VC設定','自分の読み方':'読み方','自分のチップ':'チップ','読み上げ操作':'読み上げ',
  '卓・キャラシ':'卓管理','入室パネル':'パネル','Botのバナー':'バナー','バージョン管理':'更新管理',
  '脆弱性診断':'脆弱性','サーバー連携':'連携設定','チップ管理':'チップ','現在の設定':'設定一覧','再起動の確認':'再起動',
  'Botを再起動':'再起動','設定を確認':'設定一覧','ENV・起動設定':'起動設定'};
export const labelUnits=text=>text.replace(/[^\x00-\x7f]/gu,'xx').length;
export function fitHomeLabels(labels){
  const result=[...labels],width=()=>result.reduce((n,label)=>n+labelUnits(label),0);
  const options=labels.flatMap((label,i)=>Object.hasOwn(shortNames,label)?[{i,save:labelUnits(label)-labelUnits(shortNames[label])}]:[]);
  for(const {i} of options.sort((a,b)=>b.save-a.save)){
    if(width()<=28||result.length<3)break;
    result[i]=shortNames[result[i]];
  }
  return result;
}

// Optional, explicit, per-user choices. Do not couple these to guild settings:
// changing a button must never cancel a VC entry or invalidate another user's draft.
export class ShortcutStore {
  #users=new Map();
  tail=Promise.resolve();
  constructor(path){this.path=path;}
  async load(){
    let file;
    try{file=await open(this.path,'r');}catch(error){if(error.code==='ENOENT')return this;throw error;}
    const malformed=()=>new Error('個人用のボタン配置を確認してください。');
    try{
      const info=await file.stat();
      if(!info.isFile()||info.size>maxBytes)throw malformed();
      const raw=await file.readFile();if(raw.length>maxBytes)throw malformed();
      const data=JSON.parse(raw.toString('utf8'));
      if(data?.version!==1||!Array.isArray(data.items)||data.items.length>maxUsers)throw malformed();
      const users=new Map();
      for(const item of data.items){
        if(!userId(item?.userId)||users.has(item.userId)||!valid('menu',item.menu)||!valid('admin',item.admin)||!item.menu.length&&!item.admin.length)throw malformed();
        users.set(item.userId,{userId:item.userId,menu:item.menu,admin:item.admin});
      }
      this.#users=users;return this;
    }catch{throw malformed();}finally{await file.close();}
  }
  get(id,scope){return typeof scope==='string'&&Object.hasOwn(shortcutActions,scope)?[...(this.#users.get(id)?.[scope]??[])]:[];}
  set(id,scope,items,before,verify){
    if(!userId(id)||!valid(scope,items)||!valid(scope,before)||typeof verify!=='function')return Promise.reject(new Error('ボタン配置を確認してください。'));
    const draft=[...items],expected=[...before];
    const run=this.tail.then(async()=>{
      if(await verify()===false)throw new Error('権限が変更されています。');
      if(!sameShortcuts(this.get(id,scope),expected))throw new Error('ボタン配置が変更されています。');
      if(sameShortcuts(expected,draft))return;
      const next=new Map(this.#users),item={userId:id,menu:[],admin:[],...next.get(id),[scope]:draft};
      if(!item.menu.length&&!item.admin.length)next.delete(id);else next.set(id,item);
      if(next.size>maxUsers)throw new Error('ボタン配置の登録上限です。');
      const bytes=JSON.stringify({version:1,items:[...next.values()]})+'\n';
      if(Buffer.byteLength(bytes)>maxBytes)throw new Error('ボタン配置の登録上限です。');
      const temp=`${this.path}.${randomUUID()}.tmp`;
      await mkdir(dirname(this.path),{recursive:true,mode:0o700});
      try{
        await writeFile(temp,bytes,{mode:0o600,flag:'wx'});
        if(await verify()===false)throw new Error('権限が変更されています。');
        await rename(temp,this.path);
        this.#users=next;
      }finally{await unlink(temp).catch(()=>{});}
    });
    this.tail=run.catch(()=>{});return run;
  }
}
