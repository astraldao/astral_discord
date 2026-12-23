import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as tick} from 'node:timers/promises';
import {ChannelType,GatewayIntentBits,MessageFlags,PermissionFlagsBits as P,ThreadAutoArchiveDuration} from 'discord.js';
import {createScenarioController} from '../src/scenario-ui.js';
import {createScenarioThreads} from '../src/scenario-threads.js';
import {fixture,owner,other,item,response,yes} from './helpers/scenarios.js';

const bot='15000000000000100',threadId='15000000000000101';
const serialized=p=>JSON.stringify(p);
const buttons=p=>p.components.flatMap(row=>row.toJSON().components);
const button=(p,action)=>buttons(p).find(c=>c.custom_id.endsWith(':'+action)).custom_id;
function interaction(customId,channelId=owner.channel,user=owner.user){
  return {
    customId,guildId:owner.guild,channelId,user:{id:user},isButton:()=>!!customId,isModalSubmit:()=>false,
    async deferReply({flags}){assert.equal(flags,MessageFlags.Ephemeral);this.deferred=true;this.private=true;},
    async deferUpdate(){this.deferred=true;},
    async editReply(payload){this.response=payload;},
    async reply(payload){assert.equal(payload.flags,MessageFlags.Ephemeral);this.response=payload;this.replied=true;},
    async followUp(payload){assert.equal(payload.flags,MessageFlags.Ephemeral);this.response=payload;},
  };
}
function harness(t,{full=true,...options}={}){
  const f=fixture(t,{apiKey:'',starter:true,config:{perMinute:40},...options});
  let number=17000000000000000n,active=true;
  const created=[],invited=[],sent=[],posts=new Map(),denied=new Set();
  const client={user:{id:bot},options:{intents:{has:p=>full&&p===GatewayIntentBits.MessageContent}}};
  const permissionsFor=member=>({has:p=>!denied.has(p)&&!denied.has(member.id)});
  const thread={id:threadId,guildId:owner.guild,parentId:owner.channel,type:ChannelType.PrivateThread,
    invitable:false,archived:false,locked:false,ownerId:bot,permissionsFor,
    members:{add:async id=>{invited.push(id);},fetch:async({member,force})=>{assert.ok(force);return {id:invited.includes(member)?member:'missing'};}},
    messages:{fetch:async({message,force,cache})=>{assert.ok(force);assert.equal(cache,false);return posts.get(message);}},
    async send(payload){sent.push(payload);},async setArchived(flag){this.archived=flag;},async sendTyping(){},
  };
  const parent={id:owner.channel,guildId:owner.guild,type:ChannelType.GuildText,permissionsFor,isTextBased:()=>true,
    threads:{create:async o=>{created.push(o);thread.name=o.name;return thread;}},
    async send(){assert.fail('parent must receive no public messages');}};
  const guild={id:owner.guild,client,channels:{fetch:async(id,{force})=>{assert.ok(force);return id===parent.id?parent:id===thread.id?thread:null;}},
    members:{fetchMe:async({force})=>{assert.ok(force);return {id:bot};},fetch:async({user,force})=>{assert.ok(force);return {id:user,user:{id:user,bot:false}};}}};
  const dependencies={guild,client,service:f.service,active:()=>active,now:f.time,adminAccess:yes};
  const controller=createScenarioController(dependencies),rooms=controller.threads;
  t.after(()=>controller.close());
  const start=(local=true,ctx=owner,auth=yes)=>rooms.start(ctx,local,auth);
  function post(content,change={}){
    const msg={content,id:String(++number),author:{id:owner.user},guildId:owner.guild,channelId:thread.id,channel:thread,...change};
    posts.set(msg.id,msg);return msg;
  }
  async function settle(){
    for(let n=0;rooms.busy&&n<500;n++)await tick();
    assert.equal(rooms.busy,false);
  }
  const write=async(value,changes={})=>{rooms.message(post(value,changes));await settle();return sent.at(-1);};
  return {...f,controller,rooms,start,created,invited,thread,guild,parent,sent,posts,post,write,denied,settle,
    stop:()=>{active=false;},dependencies};
}
test('menu creates an invitation-only private thread via deferred, owner-scoped controls. A second request reopens it',async t=>{
  const h=harness(t,{apiKey:'mock-key'}),open=interaction();
  await h.controller.open(open);
  assert.match(serialized(open.response),/AIで対話/);assert.match(serialized(open.response),/管理者/);
  const id=button(open.response,'talklocal');
  const forged=interaction(id,owner.channel,other.user);await h.controller.handle(forged);
  assert.equal(h.created.length,0);
  const launch=interaction(id);await h.controller.handle(launch);
  assert.ok(launch.private);assert.match(serialized(launch.response),new RegExp(threadId));
  assert.deepEqual(h.invited,[owner.user]);assert.equal(h.sent.length,1);
  assert.equal(h.created[0].type,ChannelType.PrivateThread);assert.equal(h.created[0].invitable,false);
  assert.equal(h.created[0].autoArchiveDuration,ThreadAutoArchiveDuration.OneHour);
  assert.doesNotMatch(h.created[0].name,/1500/);assert.match(serialized(h.sent[0]),/DBのみ/);
  await h.controller.handle(interaction(id));
  assert.match(await h.start(),/専用スレッド/);assert.match(await h.start(false),/別のモード/);
  assert.equal(h.created.length,1);assert.equal(h.calls.length,0);
});
test('real messages follow up, compare and save with an ephemeral button; other posters, replays, webhooks and other rooms are ignored',async t=>{
  const h=harness(t,{apiKey:'mock-key'});await h.start();
  assert.equal(h.rooms.message(h.post('CoC',{channel:h.parent,channelId:h.parent.id})),false);
  for(const change of [{author:{id:other.user}},{guildId:'19000000000000007'},{author:{id:owner.user,bot:true}},
    {webhookId:'fake'},{system:true},{partial:true}]){
    assert.ok(h.rooms.message(h.post('2PL',change)));
  }
  assert.equal(h.sent.length,1);
  const original=h.post('2人で遊べるCoC');h.rooms.message(original);h.rooms.message(original);await h.settle();
  assert.equal(h.sent.length,2);const card=h.sent[1];assert.match(serialized(card),/白百合/);
  assert.deepEqual(card.reply,{messageReference:original.id,failIfNotExists:true});
  assert.deepEqual(card.allowedMentions,{parse:[],repliedUser:false});
  const pin=button(card,'save');
  for(const i of [interaction(pin,threadId,other.user),interaction(pin,owner.channel)]){
    await h.controller.handle(i);assert.doesNotMatch(serialized(i.response),/白百合/);
  }
  assert.deepEqual(h.service.list(owner),[]);
  const ok=interaction(pin,threadId);await h.controller.handle(ok);
  assert.equal(h.service.list(owner).length,1);assert.ok(ok.private);assert.match(serialized(ok.response),/保存しました/);
  await h.controller.handle(interaction(button(card,'detail'),threadId));
  assert.match(serialized(h.sent.at(-1)),/必須/);
  const compare=await h.write('1と2を比較');assert.equal(compare.embeds.length,2);
  const filtered=await h.write('無料で秘匿HOあり');assert.match(serialized(filtered),/煉瓦と硝子/);assert.doesNotMatch(serialized(filtered),/白百合/);
  const stale=interaction(pin,threadId);await h.controller.handle(stale);assert.match(serialized(stale.response),/終了/);
  const old=await h.write('さっきの1番と比べて');assert.equal(old.embeds.length,2);
  await h.controller.handle(interaction(button(filtered,'similar'),threadId));
  assert.match(serialized(h.sent.at(-1)),/一致する作品/);assert.equal(h.calls.length,0);
  const end=await h.write('終了');assert.match(end.content,/相談を終了/);assert.ok(h.thread.archived);
  const n=h.sent.length;await h.write('2PL');assert.equal(h.sent.length,n);
});
test('without content intent the bot explains the mention requirement and only accepts its own prefix',async t=>{
  const h=harness(t,{full:false});await h.start();assert.match(serialized(h.sent[0]),/メンション/);
  for(const text of ['3人で','<@'+other.user+'> 3PL','', '今日は <@'+bot+'> 3PL'])await h.write(text);
  assert.equal(h.sent.length,1);
  const r=await h.write('<@!'+bot+'> 3人で');assert.match(serialized(r),/星の神話/);
  assert.doesNotMatch(serialized(r),/<@/);assert.equal(h.calls.length,0);
});
test('no private creation in a forum or when permission is missing; never fall back to a public thread',async t=>{
  for(const permission of [P.ViewChannel,P.CreatePrivateThreads,P.EmbedLinks,P.SendMessagesInThreads,P.UseApplicationCommands,P.ReadMessageHistory]){
    const h=harness(t);h.denied.add(permission);assert.match(await h.start(),/テキストチャンネル/);
    assert.equal(h.created.length,0);assert.equal(h.sent.length,0);
  }
  const h=harness(t);h.parent.type=ChannelType.GuildForum;await h.start();assert.equal(h.created.length,0);
  h.parent.type=ChannelType.GuildText;h.thread.type=ChannelType.PublicThread;await h.start();
  assert.equal(h.invited.length,0);assert.equal(h.sent.length,0);
  await h.start();assert.equal(h.created.length,1);
  const revoked=harness(t);let checks=0;await revoked.start(true,owner,async()=>++checks<2);
  assert.deepEqual(revoked.invited,[]);assert.equal(revoked.sent.length,0);assert.ok(revoked.thread.archived);
});
test('expired, removed, locked or detached threads retain no active handler and cannot cross into dice or speech',async t=>{
  for(const cause of ['member','visibility','archive','time','stop','closed','reboot','parent','invitable']){
    const h=harness(t,{apiKey:'mock-key'});await h.start(false);
    if(cause==='member')h.invited.pop();
    if(cause==='visibility')h.denied.add(P.ViewChannel);
    if(cause==='archive')h.thread.archived=true;
    if(cause==='time')h.advance(1200000);
    if(cause==='stop')h.stop();
    if(cause==='closed')h.rooms.drop(threadId);
    if(cause==='parent')h.thread.parentId=other.user;
    if(cause==='invitable')h.thread.invitable=true;
    const message=h.post('CoCで3PL');
    if(cause==='reboot'){
      h.rooms.close();const next=createScenarioThreads(h.dependencies);assert.ok(next.message(message));next.close();
    }else assert.ok(h.rooms.message(message));
    await h.settle();assert.equal(h.sent.length,1);assert.equal(h.calls.length,0);
  }
});
test('losing access or changing the original text during a request suppresses both import and reply',async t=>{
  for(const mutate of [h=>h.invited.pop(),(h,m)=>{m.content='別の文';},h=>h.rooms.drop(threadId)]){
    const started=Promise.withResolvers(),release=Promise.withResolvers();
    const h=harness(t,{apiKey:'mock-key',starter:false,handler:async b=>{started.resolve();await release.promise;return response(b,[item()]);}});
    await h.start(false);
    const post=h.post('CoC');h.rooms.message(post);await started.promise;
    mutate(h,post);release.resolve();await h.settle();
    assert.equal(h.sent.length,1);assert.equal(h.calls.length,1);assert.ok(h.stats().cost>0);
    assert.equal((await h.search('CoC',owner,{local:true})).rows.length,0);
  }
});
test('simultaneous creation is bounded and turns run in order even during a slow first lookup',async t=>{
  const started=Promise.withResolvers(),release=Promise.withResolvers();
  const h=harness(t,{apiKey:'mock-key',starter:false,handler:async b=>{started.resolve();await release.promise;return response(b,[item(1),item(2)])}});
  await Promise.all([h.start(false),h.start(false)]);assert.equal(h.created.length,1);
  const first=h.post('CoCで2人');h.rooms.message(first);await started.promise;
  const second=h.post('2番を詳しく');h.rooms.message(second);assert.ok(h.rooms.busy);assert.equal(h.sent.length,1);
  release.resolve();await h.settle();
  assert.equal(h.sent[1].reply.messageReference,first.id);assert.equal(h.sent[2].reply.messageReference,second.id);
  assert.match(serialized(h.sent[2]),/夜風の手紙2/);assert.equal(h.calls.length,1);
});
test('unknown outcomes never cause duplicate creation or reposts, and errors are not reflected',async t=>{
  const h=harness(t);let tries=0;
  h.parent.threads.create=async()=>{tries++;throw Error('PRIVATE /root/.env');};
  assert.doesNotMatch(await h.start(),/PRIVATE|root/);await h.start();assert.equal(tries,1);
  const open=harness(t);await open.start();
  let sends=0;open.thread.send=async()=>{sends++;throw Error('PRIVATE /root/.env');};
  await open.write('3人のCoC');assert.equal(sends,1);
  assert.equal(open.sent.length,1);assert.doesNotMatch(serialized(open.sent),/PRIVATE|root/);
});


test('end during pending research closes immediately and suppresses earlier queued and in-flight turns',async t=>{
  const started=Promise.withResolvers(),release=Promise.withResolvers(),archived=Promise.withResolvers();
  const h=harness(t,{starter:false,apiKey:'mock-key',handler:async b=>{started.resolve();await release.promise;return response(b,[item()]);}});
  h.thread.setArchived=async()=>archived.resolve();
  await h.start(false);
  h.rooms.message(h.post('CoCで探索'));await started.promise;
  for(const v of ['次の候補','安いのがいい','終了'])h.rooms.message(h.post(v));
  await archived.promise;
  release.resolve();await h.settle();
  assert.equal(h.calls.length,1);assert.equal(h.sent.length,2);assert.match(h.sent.at(-1).content,/相談を終了/);
  assert.equal((await h.search('CoC',owner,{local:true})).rows.length,0);
});

test('AI consultation continues with real local 10PL candidates on interruption and can switch permanently to DB-only',async t=>{
  const h=harness(t,{apiKey:'mock-key',handler:()=>new Response('PRIVATE',{status:503})});
  await h.start(false);
  const result=await h.write('10');
  assert.match(result.content,/Web調査は未完了/);assert.match(result.content,/もう一度/);
  assert.match(serialized(result),/基本10PL/);assert.match(serialized(result),/10-M-Carnaval/);
  assert.doesNotMatch(serialized(result),/何人|見つかりません|PRIVATE|503/);
  const local=await h.write('DBのみ');
  assert.match(local.content,/DBのみ/);assert.doesNotMatch(local.content,/もう一度|一時停止/);
  assert.match(await h.start(true),/DBのみ/);
  h.advance(301000);
  const refined=await h.write('無料で');
  assert.match(refined.content,/10PL/);assert.match(serialized(refined),/10-M-Carnaval/);
  await h.write('もう一度');await h.write('最初から');await h.write('どこか懐かしい雰囲気の物語が好き');
  assert.equal(h.calls.length,1);assert.equal(h.stats().userWeb,1);
});
