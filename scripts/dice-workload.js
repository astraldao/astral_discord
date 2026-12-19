import {createChatDice} from '../src/chat-dice.js';
import {createBeatApiDiceJudge} from '../src/beatapi-dice.js';
import {diceMessagePreview} from '../src/roll-route.js';

// Synthetic short messages only. A fixed approval for every API call makes
// routing and the cost of every subsequent reply check reproducible.
const examples=[
  "1d10ふってくれないかな？","1d10ふってもらえないかなぁ？","1d10振っていただけないでしょうか",
  "1d10ふってくれる？","ダイスふってください！","1d6をふって～！",
  "1d10ふってもらっていい？","1d10ふってもらえるとうれしい","1d6ふってみよ",
  "1d100ふってもらえませんでしょうか？","1d10ふってくれませんかね？","1d10振ってほしいです！",
  "1d6ふってちょ","2d6ふってほしー","2d6お願いしまーす",
  "1d6を振ってみよう","1d100たのんます","1d10 オナシャス",
  "1d10やって","1d10振ってくんない？","コイントスは1d2で！",
  "1d100をふってはだめ","今は1d6ふらなくていい","1d10ふっちゃだめ",
  "1d10もうふったよ","1d6の出目は4だったな","1d100で何が出た？",
  "1d10まだ振ってないよ","1d6を振ったらどうなる？","1d10ふっておいた",
  "1d6 ふってくれてありがとう","1d10ふってみたら5だった","1d6が出ない",
  "1d6って何回振ればいいの？","1d6で6出たから成功","1d6は昨日振った",
  "1d10の読み方教えて","ダイスの使い方は？","1d10再掲",
  "ロール付与お願いします","ロール お願いします","ダイスの設定どこ",
  "サイコロステーキおいしい","ロールしてもいい？","テーブルロールを買う",
  "1d10ふってもいいですか？","これ1d6かな","今日の気分は1d100点！",
  "睡眠時間は1d10時間！","寿命は1d100年だ！","!サイゼロールお願いしまーす",
  "サイゼロールの仕様","オムライス1d6人前","1d100 ってどう打つの？",
];

async function run(groups,{edited=false}={}){
  const rows=new Map(),routes={};
  let count=0,clock=0,sends=0,replies=0,members=0,bots=0,channels=0,reads=0;
  const judge=createBeatApiDiceJudge({apiKey:'not-a-real-key',now:()=>clock,fetcher:async()=>{
    sends++;return Response.json({model:'jev-1.14',answers:{should_roll:{type:'noul',noul:.92}}});
  }});
  const channel={id:'room',guildId:'guild',isTextBased:()=>true,permissionsFor:()=>({has:()=>true}),
    messages:{async fetch({message}){reads++;const source=rows.get(message);return edited?{...source,content:'編集済み'}:source;}}};
  const guild={id:'guild',members:{async fetch({user}){members++;return {id:user,user:{id:user,bot:false}};},async fetchMe(){bots++;return {};}},
    channels:{async fetch(){channels++;return channel;}}};
  const controller=createChatDice({guild,judge,now:()=>clock,random:min=>min});
  for(const group of groups){
    clock+=61000;
    await Promise.all(group.map(content=>{
      const reason=diceMessagePreview(content);routes[reason]=(routes[reason]??0)+1;
      const id=String(++count);
      const message={id,guildId:guild.id,channelId:channel.id,content,author:{id:'u'+id,bot:false},async reply(){replies++;}};
      rows.set(id,message);return controller.onMessage(message);
    }));
    rows.clear();
  }
  return {count,routes,sends,replies,discord:members+bots+channels+reads,members,bots,channels,reads};
}
export async function diceWorkload(){
  return {short:await run(examples.map(text=>[text])),localBurst:await run([['1d10','2d6','3d10','1d4']]),
    sharedBurst:await run([Array(4).fill('この1d10どうしよう')]),edited:await run([['1d6'],['この1d10どうしよう']],{edited:true})};
}
if(import.meta.main)console.log(JSON.stringify(await diceWorkload(),null,2));
