import test from 'node:test';
import assert from 'node:assert/strict';
import {ChannelType,MessageFlags,PermissionFlagsBits as P} from 'discord.js';
import {createMainMenu} from '../src/main-menu.js';
import {createAdminController} from '../src/admin.js';
import {interactionRoute} from '../src/interaction-routing.js';
import {createScenarioController} from '../src/scenario-ui.js';
import {searchScreen} from '../src/scenario-cards.js';
import {fixture,item,owner,other,response,start,sub} from './helpers/scenarios.js';

const controls=m=>m.components.flatMap(r=>r.toJSON().components);
const card=m=>m.embeds.map(e=>e.toJSON());
const summary=m=>card(m).map(e=>[e.author?.name,e.title,e.description].join('\n')).join('\n');
function compact(m){
  assert.deepEqual(m.allowedMentions.parse,[]);assert.ok(m.components.length<=5);
  assert.ok(card(m).length<=3);
  let length=0;
  for(const e of card(m)){
    assert.ok(e.title.length<=256);assert.ok(e.description.length<=4096);
    length+=e.title.length+e.description.length+e.footer.text.length+(e.author?.name?.length??0);
  }
  assert.ok(length<=6000);
  for(const r of m.components){
    const c=r.toJSON().components;
    assert.ok(c.length<=3);
    for(const v of c){
      assert.ok(v.custom_id.length<=100);
      if(v.options)assert.ok(v.options.length>=1&&v.options.length<=25);
    }
  }
  assert.doesNotMatch(JSON.stringify(m),/PRIVATE|SAMPLE-ONLY|API_KEY|\\node_modules|stacktrace|developer|@everyone|sqlite|file:\/\//iu);
}
function interaction(ctx=owner,{customId,command,values,input,option='scenario'}={}){
  const kind=command?'command':input!==undefined?'modal':values?'string':'button';
  const i={guildId:ctx.guild,channelId:ctx.channel,user:{id:ctx.user},customId,commandName:command,acks:[],messages:[],
    options:{getString:()=>option},values,fields:{getTextInputValue:id=>{assert.equal(id,'conditions');return input;}},
    isButton:()=>kind==='button',isChatInputCommand:()=>kind==='command',isModalSubmit:()=>kind==='modal',
    isStringSelectMenu:()=>kind==='string',isAnySelectMenu:()=>kind==='string',
    message:command?undefined:{flags:{has:flag=>flag===MessageFlags.Ephemeral}},
    async deferUpdate(){this.acks.push('update');this.deferred=true;},
    async deferReply(p){assert.equal(p.flags,MessageFlags.Ephemeral);this.acks.push('reply');this.deferred=true;},
    async showModal(m){this.acks.push('modal');this.replied=true;this.modal=m.toJSON();},
    async editReply(m){this.messages.push(m);this.result=m;},
  };
  return i;
}
function ui(t,options={}){
  const f=fixture(t,{starter:true,apiKey:'',config:{perMinute:25},...options});
  let read=true,admin=true,active=true,thread=false,privateMember=true;
  const guild={id:owner.guild,members:{fetch:async({user,force})=>{assert.ok(force);return {id:user,user:{bot:false}};}},
    channels:{fetch:async(id,{force})=>{
      assert.ok(force);
      if(read==='error')throw Error('PRIVATE_native /node_modules/token');
      return {id,guildId:owner.guild,isTextBased:()=>true,type:thread?ChannelType.PrivateThread:ChannelType.GuildText,
        permissionsFor:()=>({has:p=>[P.ViewChannel,P.UseApplicationCommands].includes(p)&&read}),members:{fetch:async({member})=>({id:privateMember?member:'wrong'})}};
    }}};
  const c=createScenarioController({guild,service:f.service,adminAccess:async()=>admin,active:()=>active,now:f.time});
  t.after(()=>c.close());
  const menu=createMainMenu({guild,openScenario:c.open,access:async()=>({admin:false})});
  async function open(ctx=owner){
    const i=interaction(ctx,{command:'menu'});await menu.handle(i);
    assert.deepEqual(i.acks,['reply']);compact(i.result);return i.result;
  }
  async function handle(ctx,args){
    const i=interaction(ctx,args);
    assert.equal(interactionRoute(i)?.target,'scenario');
    await c.handle(i);
    assert.equal(i.acks.length,1);
    for(const m of i.messages)compact(m);
    return i;
  }
  function control(m,action){
    const ctrl=controls(m).find(v=>v.custom_id.endsWith(':'+action));assert.ok(ctrl,action+' missing in '+summary(m));return ctrl.custom_id;
  }
  const click=(m,name,values,ctx=owner)=>handle(ctx,{customId:control(m,name),values});
  const send=(modal,input,ctx=owner)=>handle(ctx,{customId:modal.custom_id,input});
  const search=async(m,name,input,ctx=owner)=>{
    const form=await click(m,name,undefined,ctx);assert.deepEqual(form.acks,['modal']);assert.ok(form.modal.custom_id.length<=100);
    const i=await send(form.modal,input,ctx);assert.match(summary(i.messages[0]),/検索中/);return i.result;
  };
  return {...f,open,click,send,search,handle,control,c,read:v=>read=v,admin:v=>admin=v,active:v=>active=v,
    privateThread:member=>{thread=true;privateMember=member;}};
}
test('slash selection opens a private search and its modal defers before work; the card and details show only verified facts',async t=>{
  const f=ui(t),home=await f.open();
  assert.match(summary(home),/シナリオ検索/);assert.match(summary(home),/DBのみ/);
  const result=await f.search(home,'new','3人でシティがいい');
  assert.match(summary(result),/星の神話、エンドロール/);assert.match(summary(result),/ロスト率 ｜ 未確認/);
  assert.match(summary(result),/英語・オカルト・天文学・音楽/);assert.match(summary(result),/600円/);
  assert.match(summary(result),/https:\/\/booth.pm\/ja\/items\/647539/);assert.match(summary(result),/7日以上前/);
  const detail=(await f.click(result,'detail')).result;
  assert.match(summary(detail),/秘匿HO 未確認/);assert.match(summary(detail),/準推奨/);
  assert.match(summary(detail),/SPLL 107588/);assert.match(summary(detail),/確認 <t:/);
  const back=(await f.click(detail,'list')).result;assert.equal(card(back)[0].title,card(result)[0].title);
  assert.equal(f.calls.length,0);
});
test('a thread keeps only the current user’s filters, allows a new search or follow-up, then discards the context',async t=>{
  const f=ui(t);
  const first=await f.search(await f.open(),'local','2人で遊べるCoC');
  assert.match(summary(first),/1 \/ 2/);
  for(const ctx of [other,{...owner,channel:'19000000000000008'}]){
    const home=await f.open(ctx);assert.doesNotMatch(summary(home),/前回の条件/);
    const attempt=await f.click(first,'more',undefined,ctx);assert.match(summary(attempt.result),/続けられません/);
  }
  const resumed=await f.open();assert.match(summary(resumed),/前回の条件/);
  const next=await f.search(resumed,'more','やっぱり無料で、秘匿HOあり');
  assert.match(summary(next),/2PL/);assert.match(summary(next),/煉瓦と硝子/);
  const empty=await f.search(next,'more','ボイセ2時間以内で');
  assert.match(summary(empty),/一致する作品は見つかりません/);
  assert.equal(summary(empty).match(/？/gu)?.length,1);
  const fresh=await f.search(await f.open(),'new','3人で');
  assert.match(summary(fresh),/星の神話/);assert.doesNotMatch(summary(fresh),/無料/);
  f.advance(20*60000);
  assert.match(summary((await f.click(fresh,'detail')).result),/続けられません/);
  assert.doesNotMatch(summary(await f.open()),/前回の条件/);
});
test('save, view and remove a personal shortlist; others in the same channel cannot inspect or change it',async t=>{
  const f=ui(t);
  const r=await f.search(await f.open(),'local','3PL');
  const saved=(await f.click(r,'save')).result;assert.match(summary(saved),/候補に保存しました/);
  assert.equal(f.service.list(owner).length,1);assert.equal(f.service.list(other).length,0);
  for(const ctx of [other,sub,{...owner,channel:'16000000000000032'}]){
    const forged=await f.click(saved,'remove',undefined,ctx);
    assert.deepEqual(forged.acks,['reply']);assert.doesNotMatch(summary(forged.result),/星の神話/);
    assert.equal(f.service.list(owner).length,1);
  }
  const shelf=(await f.click(await f.open(),'saved')).result;assert.match(summary(shelf),/星の神話/);
  const empty=(await f.click(shelf,'remove')).result;assert.match(summary(empty),/まだ候補がありません/);
  assert.equal(f.service.list(owner).length,0);
});
test('result selector and comparison work without requesting another API call; extra and repeated indices fail closed',async t=>{
  const f=ui(t,{apiKey:'mock-secret',starter:false,handler:b=>response(b,[item(11),item(22),item(33)])});
  const r=await f.search(await f.open(),'new','2PL');
  assert.match(summary(r),/選択次第/);assert.equal(f.calls.length,1);
  const jump=(await f.click(r,'jump',['1'])).result;assert.match(summary(jump),/夜風の手紙22/);
  const pick=(await f.click(jump,'go',['pick'])).result;
  for(const values of [['0','0'],['0','3'],['0'],['0','1','2','3'],['01','0'],['__proto__','0']]){
    const denied=await f.click(pick,'compare',values);assert.doesNotMatch(summary(denied.result),/夜風/);
  }
  const comparison=(await f.click(pick,'compare',['2','1'])).result;
  assert.equal(comparison.embeds.length,2);assert.match(card(comparison)[0].title,/33/);assert.match(card(comparison)[1].title,/22/);
  const back=(await f.click(comparison,'list')).result;assert.equal(card(back)[0].title,card(jump)[0].title);
  assert.equal(f.calls.length,1);
});
test('similar uses the chosen record without exposing a raw id control and never recommends itself',async t=>{
  const f=ui(t,{starter:false,apiKey:'mock-test',handler:b=>response(b,[item(10),item(20)])});
  const result=await f.search(await f.open(),'new','CoCで2人');
  assert.match(summary(result),/夜風の手紙10/);
  const similar=(await f.click(result,'similar')).result;assert.match(summary(similar),/夜風の手紙20/);
  assert.equal(f.calls.length,2);assert.equal(JSON.parse(f.calls[1].body.input).exclude,'https://booth.pm/ja/items/10');
  assert.equal(JSON.parse(f.calls[1].body.input).similarTo.system,'CoC');
});
test('a replayed, replaced, expired, out-of-scope or cross-user form cannot issue an external request',async t=>{
  const f=ui(t,{apiKey:'fake-only'});
  const home=await f.open(),old=(await f.click(home,'new')).modal,fresh=(await f.click(home,'local')).modal;
  for(const [modal,ctx] of [[old,owner],[fresh,other],[fresh,sub]])assert.match(summary((await f.send(modal,'CoC',ctx)).result),/続けられません/);
  const local=await f.send(fresh,'CoC');assert.equal(local.messages.length,2);
  await f.send(fresh,'CoC');const another=(await f.click(await f.open(),'new')).modal;
  f.advance(20*60000);await f.send(another,'CoC');assert.equal(f.calls.length,0);
});
test('a second submit during a search never duplicates work or replaces the original response',async t=>{
  const entered=Promise.withResolvers(),release=Promise.withResolvers();
  const f=ui(t,{starter:false,apiKey:'fake-only',handler:async b=>{entered.resolve();await release.promise;return response(b,[item()]);}});
  const form=(await f.click(await f.open(),'new')).modal,run=f.send(form,'CoC');await entered.promise;
  const duplicate=await f.send(form,'CoC');assert.deepEqual(duplicate.acks,['reply']);
  release.resolve();assert.match(summary((await run).result),/夜風/);assert.equal(f.calls.length,1);
});
test('loss of thread membership, shutdown or a failed member lookup never leaks items, user input or an exception',async t=>{
  const f=ui(t);
  f.privateThread(true);
  const r=await f.search(await f.open(),'local','CoC');
  f.privateThread(false);assert.doesNotMatch(summary((await f.click(r,'save')).result),/神話|夜風|硝子|白百合/);
  f.privateThread(true);f.read('error');assert.match(summary((await f.click(r,'save')).result),/続けられません/);
  f.read(true);f.active(false);await f.click(r,'save');assert.equal(f.service.list(owner).length,0);
});
test('scenario usage requires live admin authority even when entering from a slash choice; no search, prompt or secret is rendered',async t=>{
  const f=ui(t,{starter:false,apiKey:'mock-test'});
  await f.search(await f.open(),'new','3人で');
  const c=createAdminController({settings:{get:()=>({targetIds:[],words:[]})},guild:{},access:async()=>true,openScenarios:f.c.admin});
  const view=async()=>{const i=interaction(owner,{command:'admin',option:'open-scenarios'});await c.handle(i);compact(i.result);return summary(i.result);};
  const text=await view();assert.match(text,/シナリオ検索 \/ 使用量/);assert.match(text,/残り/);
  assert.match(text,/このサーバー 1\/20/);assert.match(text,/あなた 1\/5/);
  assert.doesNotMatch(text,/夜風|mock-test|3人|15000000000000003/);
  f.admin(false);assert.doesNotMatch(await view(),/残り|Web調査の予約額/);
  assert.equal(f.calls.length,1);
});
test('large shelves and the comparison action always fit Discord control and embed limits',()=>{
  const saved=Array.from({length:50},(_,i)=>({...item(i+1,{title:'仮'.repeat(80)}),checkedAt:start}));
  const session={tab:'saved',saved,view:'summary',key:'a'.repeat(24),index:0};
  for(const index of [0,24,25,49]){
    for(const view of ['summary','detail','pick','compare']){
      const m=searchScreen({...session,index,view,compare:[0,1,2]},start);compact(m);
    }
  }
});

test('private DB-only mode stays local for follow-ups and similar searches, including a saved candidate',async t=>{
  const f=ui(t,{apiKey:'mock-only-key'});
  const home=await f.open();
  const result=await f.search(home,'local','「2人で、現代日本のCoCがいい」');
  assert.match(summary(result),/煉瓦と硝子/);assert.match(summary(result),/DBのみ/);
  const refined=await f.search(result,'more','無料がいいな');
  const saved=(await f.click(refined,'save')).result;
  const shelf=(await f.click(saved,'go',['saved'])).result;
  await f.click(shelf,'similar');
  assert.equal(f.calls.length,0);
});

test('interrupted forms retry from the same private screen, recheck access, preserve filters and avoid early calls',async t=>{
  const f=ui(t,{starter:false,apiKey:'mock-only-key',handler:(b,n)=>n===1?new Response('PRIVATE',{status:401}):
    response(b,[item(33,{minPlayers:10,maxPlayers:10})])});
  const first=await f.search(await f.open(),'new','10人でCoC6');
  assert.match(summary(first),/Web調査は完了していません/);assert.match(summary(first),/10PL/);
  assert.doesNotMatch(summary(first),/何人|見つかりません|401|認証/);
  assert.match(summary((await f.click(first,'retry',undefined,other)).result),/続けられません/);
  const early=(await f.click(first,'retry')).result;
  assert.equal(f.calls.length,1);assert.equal(f.stats().minute,1);
  const status=interaction(owner,{command:'admin'});await f.c.admin(status);
  assert.match(summary(status.result),/直近の失敗/);assert.match(summary(status.result),/認証/);compact(status.result);
  f.admin(false);await assert.rejects(f.c.admin(interaction(owner,{command:'admin'})));
  f.advance(300000);
  const ok=(await f.click(early,'retry')).result;
  assert.match(summary(ok),/夜風の手紙33/);
  assert.deepEqual(JSON.parse(f.calls[1].body.input).conditions,{players:10,system:'CoC',edition:'6版'});
  await f.click(early,'retry');assert.equal(f.calls.length,2);
  assert.ok(!controls(ok).some(c=>c.custom_id.endsWith(':retry')));
});
