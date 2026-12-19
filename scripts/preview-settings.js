import {adminScreen} from '../src/admin.js';
import {createSettingChanges} from '../src/admin-settings.js';
import {previewPanels} from './preview-panels.js';

const id=n=>String(110000000000000000n+BigInt(n));
const names=['待合ロビー','喫茶室','談話室','星の部屋','休憩室','作業室','雑談室','第1卓','第2卓','第3卓','第4卓','第5卓','第6卓','第7卓'];
const channels=new Map(names.map((name,n)=>[id(n),name]));
const config={version:1,seconds:5,voice:true,volume:30,enforce:true,words:[],panel:null,lobbyId:id(0),targetIds:names.slice(1).map((_,n)=>id(n+1))};
const screen=(view,settings=config,stage=null,page=0)=>{
  const m=adminScreen({id:'example',view,stage,page},settings,id=>channels.get(id)),e=m.embeds[0];
  e.setDescription(e.data.description.replace(/<#(\d+)>/gu,(_,key)=>'🔊 '+channels.get(key)));
  return m;
};
const review={id:'example',view:'vc'};
const changes=createSettingChanges({settings:{get:()=>config},sessions:{get:()=>review},access:async()=>true,pendingCount:()=>2});
await changes.choose(review,{user:{id:'example'}},config,'remove',[id(2),id(3),id(4)]);
const scenes=[
  ['最初の準備','最初にロビーを選びます。入室先がなければ解除は無効です。',screen('vc',{...config,targetIds:[],lobbyId:null})],
  ['入室先をまとめて追加','登録済みの件数と、あと何件選べるかを表示します。',screen('pick-add')],
  ['パネルの設置','初期設定のあとも、同じ場所から待機時間や入室ルールを変更できます。',screen('vc')],
  ['登録を解除','表示中のページから複数選べます。チャンネル自体は残ります。',screen('pick-remove')],
  ['変更内容と予約を確認','対象の予約が増えた場合は、新しい確認が必要です。',screen('vc',config,review.stage)],
  ['現在の設定','一覧を送りながら、ダイスの設定も確認できます。',screen('overview',config,null,1)],
];
process.stdout.write(previewPanels('v8.5　入室先と管理画面',scenes));
