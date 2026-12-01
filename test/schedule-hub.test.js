import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,mkdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ChannelType as C,PermissionFlagsBits as P,Collection} from 'discord.js';
import {createScheduleHub} from '../src/schedule-hub.js';
import {ScheduleStore} from '../src/schedule-store.js';
import {createScheduleController} from '../src/schedule-ui.js';
import {createSharedScheduleController} from '../src/shared-schedule-ui.js';
import {scheduleActions} from '../src/schedule-actions.js';
import {createGuildRuntime} from '../src/guild-runtime.js';
import {createSharedBotResources} from '../src/shared-bot-resources.js';
import {fakeGuild,G,S,U,B,A,D} from './helpers/server-network-fixture.js';
const event={title:'同期する予定',date:'2026/10/28',time:'20:00-21:00',place:'VC',description:'説明'};
async function fixture(path=null){let enabled=true;const core=new ScheduleStore(path),hub=await createScheduleHub({primary:G,core,registered:id=>[G,S].includes(id)&&enabled}).load();const main=hub.view(G),sub=hub.view(S),id=await main.create('メインの予定');await hub.refresh();return {hub,core,main,sub,id,enabled:value=>enabled=value};}
const interaction=(guildId= S,channelId=D,customId)=>({guildId,channelId,customId,user:{id:U},replies:[],isModalSubmit:()=>false,message:{flags:{has:()=>true}},async deferReply(){this.deferred=true;},async deferUpdate(){this.deferred=true;},async editReply(p){this.replies.push(p);},async reply(p){this.replied=true;this.replies.push(p);},async showModal(modal){this.modal=modal;}});
const last=i=>i.replies.at(-1),body=i=>JSON.stringify(last(i)),click=(s,action,values)=>Object.assign(interaction(S,D,`schedule:${s.id}:${s.turn}:${action}`),{values});
function guild(id,channel){const bot={id:B},member={id:U,permissions:{has:()=>true}},messages=new Map(),g={id,members:{me:bot,fetch:async()=>member,fetchMe:async()=>bot},channels:{fetch:async target=>{if(target!==channel)throw new Error('wrong guild');return c;}}};let next=BigInt(channel)+10n;const c={id:channel,guildId:id,type:C.GuildText,permissionsFor:()=>({has:()=>true}),messages:{fetch:async arg=>{const key=typeof arg==='string'?arg:arg.message;if(!messages.has(key))throw {code:10008};return messages.get(key);}},async send(p){const message={id:String(next++),author:{id:B},components:p.components.map(r=>({components:r.components.map(b=>({customId:b.toJSON().custom_id}))})),payload:p,edits:0,async edit(p){this.payload=p;this.edits++;},async delete(){messages.delete(this.id);}};messages.set(message.id,message);return message;}};return {g,c,messages};}
test('main additions edits colors deletion and history are read from one canonical source',async()=>{const f=await fixture(),id=await f.main.putEvent(f.id,null,event);assert.equal(f.sub.calendar(f.id).events[0].title,event.title);await f.main.putEvent(f.id,id,{...event,title:'更新'},0);assert.equal(f.sub.calendar(f.id).events[0].title,'更新');await f.main.setEventColor(f.id,id,'red',1);assert.equal(f.sub.calendar(f.id).events[0].color,'red');await f.main.removeEvent(f.id,id,2);assert.equal(f.sub.calendar(f.id).events.length,0);assert.ok(f.sub.calendar(f.id).history.length);await f.hub.close();});
test('publication channels months and IDs remain scoped to each server',async()=>{const f=await fixture(),main=await f.main.reserve(f.id,A,'2026-10'),sub=await f.sub.reserve(f.id,D,'2026-11');await f.main.complete(main,A);await f.sub.complete(sub,D);assert.deepEqual(f.main.calendar(f.id).publications.map(p=>p.id),[main]);assert.deepEqual(f.sub.metadata()[0].publications.map(p=>p.id),[sub]);assert.throws(()=>f.main.publication(sub));assert.throws(()=>f.sub.publication(main));await f.sub.changeMonth(sub,'2026-12',JSON.stringify(f.sub.publication(sub)));assert.equal(f.main.publication(main).month,'2026-10');await f.hub.close();});
test('legacy unscoped publications belong to main only and pending reservations survive loading',async()=>{const core=new ScheduleStore(),id=await core.create('legacy'),p=await core.reserve(id,A,'2026-10'),hub=await createScheduleHub({primary:G,core,registered:()=>true}).load();assert.equal(hub.view(G).publication(p).status,'pending');assert.equal(hub.view(S).calendar(id).publications.length,0);assert.throws(()=>hub.view(S).publication(p));assert.equal(Object.hasOwn(core.publication(p),'guildId'),false);await hub.close();});
test('sub event mutations are rejected even when called without UI controls',async()=>{const f=await fixture(),id=await f.main.putEvent(f.id,null,event),before=f.main.calendar(f.id);for(const fn of [()=>f.sub.create('bad'),()=>f.sub.rename(f.id,'bad',1),()=>f.sub.putEvent(f.id,null,event),()=>f.sub.putEvents(f.id,[event],1),()=>f.sub.importEvents(f.id,[event],1),()=>f.sub.removeEvent(f.id,id,0),()=>f.sub.setEventColor(f.id,id,'red',0),()=>f.sub.shiftEvents(f.id,[id],1,1),()=>f.sub.restoreHistory(f.id,'bad',1),()=>f.sub.clearHistory(f.id,1,'bad')])await assert.rejects(fn(),/メインサーバー/);assert.deepEqual(f.main.calendar(f.id),before);await f.hub.close();});
test('sub cannot complete change cancel or unpublish a main reservation through a forged ID',async()=>{const f=await fixture(),p=await f.main.reserve(f.id,A,'2026-10');await assert.rejects(f.sub.complete(p,A),/このサーバー/);await assert.rejects(f.sub.cancelPending(p,JSON.stringify(f.main.publication(p))),/このサーバー/);await f.main.complete(p,A);await assert.rejects(f.sub.changeMonth(p,'2026-11',JSON.stringify(f.main.publication(p))),/このサーバー/);await assert.rejects(f.sub.unpublish(p,JSON.stringify(f.main.publication(p))),/このサーバー/);assert.equal(f.main.publication(p).status,'ready');await f.hub.close();});
test('registration and caller checks are repeated within queued writes including optional revision arguments',async()=>{const f=await fixture();let release;const blocked=f.main.rename(f.id,'first',0,()=>new Promise(r=>{release=r;}));await new Promise(r=>setImmediate(r));const next=f.main.putEvent(f.id,null,event);f.enabled(false);release();await assert.rejects(blocked);await assert.rejects(next);assert.equal(f.core.calendar(f.id).events.length,0);assert.throws(()=>f.sub.metadata());await f.hub.close();});
test('per-server publication caps allow five main plus five sub posts without mixing them',async()=>{const f=await fixture();for(let n=0;n<5;n++){await f.main.reserve(f.id,String(BigInt(A)+BigInt(n)),`2026-0${n+1}`);await f.sub.reserve(f.id,String(BigInt(D)+BigInt(n)),`2026-0${n+1}`);}assert.equal(f.main.calendar(f.id).publications.length,5);assert.equal(f.sub.calendar(f.id).publications.length,5);await assert.rejects(f.sub.reserve(f.id,D,'2026-10'),/5件/);await f.hub.close();});
test('one store queue prevents publication completion and event edits from overwriting each other',async()=>{const f=await fixture(),p=await f.sub.reserve(f.id,D,'2026-10');await Promise.all([f.main.putEvent(f.id,null,event),f.sub.complete(p,D)]);assert.equal(f.sub.calendar(f.id).events.length,1);assert.equal(f.sub.publication(p).status,'ready');assert.equal(f.core.calendar(f.id).publications[0].guildId,S);await f.hub.close();});
test('canonical data roundtrips while old sub files remain untouched',async()=>{const root=await mkdtemp(join(tmpdir(),'calendar-hub-'));try{const path=join(root,'schedules.json'),subPath=join(root,'guilds',S,'schedules.json');await mkdir(join(root,'guilds',S),{recursive:true});const old='{"version":1,"calendars":[]}\n';await writeFile(subPath,old);let f=await fixture(path);await f.main.putEvent(f.id,null,event);const p=await f.sub.reserve(f.id,D,'2026-10');await f.sub.complete(p,D);const id=f.id;await f.hub.close();const hub=await createScheduleHub({primary:G,path,registered:()=>true}).load();assert.equal(hub.view(S).calendar(id).events[0].title,event.title);assert.equal(hub.view(S).publication(p).guildId,S);assert.equal(await readFile(subPath,'utf8'),old);await hub.close();}finally{await rm(root,{recursive:true,force:true});}});
test('failed saves do not emit a refresh or expose uncommitted data',async()=>{const f=await fixture();let refreshes=0;f.hub.register(S,async()=>{refreshes++;return {updated:0,failed:0};});f.core.save=async()=>{throw new Error('disk');};await assert.rejects(f.main.putEvent(f.id,null,event));await new Promise(r=>setImmediate(r));assert.equal(refreshes,0);assert.equal(f.sub.calendar(f.id).events.length,0);await f.hub.close();});
test('a source update during an active refresh schedules another pass instead of losing the newer change',async()=>{const f=await fixture();let release,calls=0;f.hub.register(S,async()=>{calls++;if(calls===1)await new Promise(r=>{release=r;});return {updated:1,failed:0};});const active=f.hub.refresh();await new Promise(r=>setImmediate(r));await f.main.putEvent(f.id,null,event);release();await active;assert.equal(calls,2);await f.hub.close();});
test('a failed destination refresh does not stop main updates or other destinations',async()=>{const f=await fixture();let source=0;f.hub.register(G,async()=>{source++;return {updated:1,failed:0};});f.hub.register(S,async()=>{throw new Error('PRIVATE_ERROR');});await f.main.putEvent(f.id,null,event);const r=await f.hub.refresh();assert.ok(r.failed>=1);assert.ok(source>=1);assert.equal(f.main.calendar(f.id).events.length,1);await f.hub.close();});
test('read-only publisher screens expose sharing but no event mutation controls and reject forged edits',async()=>{const f=await fixture();await f.main.putEvent(f.id,null,event);const g=guild(S,D),controller=createScheduleController({guild:g.g,store:f.sub,access:async()=>{},refreshShared:()=>f.hub.refresh()}),i=interaction();await controller.openAdmin(i);const s=[...controller.sessions.sessions.values()][0];assert.equal(s.readOnly,true);assert.match(body(i),/メインと同期/);assert.doesNotMatch(body(i),/new-calendar/);await controller.handle(click(s,'calendar',[f.id]));const raw=click(s,'new-event');await controller.handle(raw);assert.equal(raw.modal,undefined);assert.match(body(raw),/メインサーバー/);await controller.handle(click(s,'tools'));const tools=scheduleActions(s,f.sub.calendar(f.id)).map(x=>x.value);assert.ok(tools.includes('sharing'));for(const value of ['import','organize','rename','new-event'])assert.ok(!tools.includes(value));await f.hub.close();});
test('publishing the main calendar in sub uses local confirmation and one reserved post only',async()=>{const f=await fixture(),g=guild(S,D),controller=createScheduleController({guild:g.g,store:f.sub,access:async()=>{},refreshShared:()=>f.hub.refresh()}),i=interaction();await controller.openAdmin(i);const s=[...controller.sessions.sessions.values()][0];await controller.handle(click(s,'calendar',[f.id]));await controller.handle(click(s,'publish'));await controller.handle(click(s,'channel',[D]));assert.equal(g.messages.size,0);await controller.handle(click(s,'send'));assert.equal(g.messages.size,1);assert.equal(f.main.calendar(f.id).publications.length,0);assert.equal(f.sub.calendar(f.id).publications.length,1);assert.equal(f.sub.calendar(f.id).publications[0].guildId,S);await f.hub.close();});
test('main event updates refresh both native posted panels without duplicate sends',async()=>{const f=await fixture(),a=guild(G,A),b=guild(S,D),main=createScheduleController({guild:a.g,store:f.main,access:async()=>{}}),sub=createScheduleController({guild:b.g,store:f.sub,access:async()=>{}});f.hub.register(G,()=>main.refresh());f.hub.register(S,()=>sub.refresh());for(const [view,g]of [[f.main,a],[f.sub,b]]){const p=await view.reserve(f.id,g.c.id,'2026-10'),message=await g.c.send({components:[{components:[{toJSON:()=>({custom_id:`schedule:panel:${p}`})}]}]});await view.complete(p,message.id);}await f.hub.refresh();await f.main.putEvent(f.id,null,{...event,title:'両サーバーに反映'});await f.hub.refresh();assert.equal(a.messages.size,1);assert.equal(b.messages.size,1);for(const g of [a,b])assert.match(JSON.stringify([...g.messages.values()][0].payload),/両サーバーに反映/);await f.hub.close();});
test('a sub viewer sees only a verified sub publication, never main-only calendar titles',async()=>{const f=await fixture(),g=guild(S,D);await f.main.putEvent(f.id,null,event);const secret=await f.main.create('メイン専用の秘密'),p=await f.main.reserve(secret,A,'2026-10');await f.main.complete(p,A);const dir=createSharedScheduleController({guild:g.g,store:f.sub,openCalendar:()=>assert.fail()});const i=interaction();await dir.open(i);assert.doesNotMatch(body(i),/メイン専用の秘密|メインの予定/);assert.match(body(i),/共有予定表がありません/);await f.hub.close();});
test('unpublishing in sub leaves main publication and events intact',async()=>{const f=await fixture(),a=await f.main.reserve(f.id,A,'2026-10'),b=await f.sub.reserve(f.id,D,'2026-10');await f.main.complete(a,A);await f.sub.complete(b,D);await f.sub.unpublish(b,JSON.stringify(f.sub.publication(b)));assert.equal(f.main.publication(a).status,'ready');assert.equal(f.sub.calendar(f.id).publications.length,0);await f.hub.close();});
test('closing the hub prevents further reads and writes',async()=>{const f=await fixture();await f.hub.close();assert.throws(()=>f.main.calendar(f.id));await assert.rejects(f.main.putEvent(f.id,null,event));});
test('source bulk edits import and restoration keep existing revision checks through the shared facade',async()=>{const f=await fixture(),ids=await f.main.putEvents(f.id,[event],0);await f.main.shiftEvents(f.id,ids,1,1);let c=f.main.calendar(f.id);assert.equal(f.sub.calendar(f.id).events[0].date,'2026-10-29');const history=c.history.at(-1);await f.main.restoreHistory(f.id,history.id,c.revision);assert.equal(f.sub.calendar(f.id).events[0].date,'2026-10-28');c=f.main.calendar(f.id);await f.main.importEvents(f.id,[{...event,title:'取り込み'}],c.revision);assert.equal(f.sub.calendar(f.id).events.length,2);await assert.rejects(f.main.rename(f.id,'stale',0));await f.hub.close();});
test('revoked publisher checks inside the save queue leave no cross-server reservation',async()=>{const f=await fixture();let checks=0;await assert.rejects(f.sub.reserve(f.id,D,'2026-10',()=>{if(++checks===2)throw new Error('revoked');}));assert.equal(f.sub.calendar(f.id).publications.length,0);await f.hub.close();});
test('a main publication ID cannot open a calendar through a sub viewer interaction',async()=>{const f=await fixture(),p=await f.main.reserve(f.id,A,'2026-10');await f.main.complete(p,A);const g=guild(S,D),controller=createScheduleController({guild:g.g,store:f.sub,access:async()=>{}}),i=interaction();await controller.openShared(i,p);assert.doesNotMatch(body(i),/メインの予定/);assert.match(body(i),/このサーバー/);assert.equal(controller.sessions.sessions.size,0);await f.hub.close();});
test('real main and sub runtimes use the canonical store and leave the previous sub file untouched',async()=>{const root=await mkdtemp(join(tmpdir(),'calendar-runtime-')),f=await fixture(join(root,'main','schedules.json')),runtimes=[];try{const a=fakeGuild(G),b=fakeGuild(S),mainChannel=guild(G,A),subChannel=guild(S,D);a.g.channels.cache.set(A,mainChannel.c);b.g.channels.cache.set(D,subChannel.c);for(const pair of [a,b])pair.g.commands={create:async c=>c,fetch:async()=>new Collection()};const subPath=join(root,'sub','schedules.json'),old='{"version":1,"calendars":[]}\n';await mkdir(join(root,'sub'),{recursive:true});await writeFile(subPath,old);const p=await f.sub.reserve(f.id,D,'2026-10'),message=await subChannel.c.send({components:[{components:[{toJSON:()=>({custom_id:`schedule:panel:${p}`})}]}]});await f.sub.complete(p,message.id);const common={scheduleHub:f.hub,sharedResources:createSharedBotResources(),client:{options:{intents:{has:()=>true}},user:{id:B},guilds:{fetch:async id=>id===G?a.g:b.g}},env:{GUILD_ID:G},runtimeEnv:{snapshot:()=>({running:{},effective:{},values:{},pending:false,revision:'{}'}),tail:Promise.resolve()},resourcePresence:{activeCount:0,activity:()=>()=>{},track:fn=>fn()},updateClient:{request:async()=>({supported:false,current:{version:'test'},phase:'idle'})},diceJudge:{enabled:false,snapshot:()=>({enabled:false})},voiceProbe:{busy:false},botVersion:'test',network:{ui:{open:async()=>{},handle:async()=>{}}},globalBusy:()=>false,voiceBusy:()=>false};for(const [pair,name]of [[a,'main'],[b,'sub']])runtimes.push(await createGuildRuntime({...common,guild:pair.g,root:join(root,name)}));await f.main.putEvent(f.id,null,{...event,title:'ランタイムを通した同期'});await f.hub.refresh();assert.match(JSON.stringify(message.payload),/ランタイムを通した同期/);assert.equal(subChannel.messages.size,1);assert.equal(await readFile(subPath,'utf8'),old);runtimes[1].activate();const command=Object.assign(interaction(S,D),{commandName:'admin',options:{getString:()=>null},isChatInputCommand:()=>true,isButton:()=>false});await runtimes[1].interaction(command);assert.ok(last(command));}finally{for(const r of runtimes)r.freeze();for(const r of runtimes)await r.drain();await f.hub.close();await rm(root,{recursive:true,force:true});}});
test('sub calendar has a visible sharing button that opens a hub without reserving or sending',async()=>{const f=await fixture(),g=guild(S,D),controller=createScheduleController({guild:g.g,store:f.sub,access:async()=>{},now:()=>Date.parse('2026-10-28T12:00:00Z')}),i=interaction();await controller.openAdmin(i);const s=[...controller.sessions.sessions.values()][0];const selected=click(s,'calendar',[f.id]);await controller.handle(selected);const button=last(selected).components.flatMap(r=>r.toJSON().components).find(c=>c.label==='共有・投稿');assert.ok(button);assert.equal(button.type,2);const opened=click(s,'sharing');await controller.handle(opened);assert.equal(s.view,'sharing');assert.match(body(opened),/新しく共有する/);assert.match(body(opened),/共有済みの投稿/);assert.ok(last(opened).components.flatMap(r=>r.toJSON().components).find(c=>c.label==='共有済みの投稿').disabled);assert.equal(f.sub.calendar(f.id).publications.length,0);assert.equal(g.messages.size,0);await controller.handle(click(s,'publish'));assert.equal(s.view,'publish');assert.equal(g.messages.size,0);await f.hub.close();});
test('main calendar exposes the same visible sharing entry without adding a slash command',async()=>{const f=await fixture(),g=guild(G,A),controller=createScheduleController({guild:g.g,store:f.main,access:async()=>{}}),i=interaction(G,A);await controller.openAdmin(i);const s=[...controller.sessions.sessions.values()][0],selected=Object.assign(interaction(G,A,`schedule:${s.id}:${s.turn}:calendar`),{values:[f.id]});await controller.handle(selected);assert.ok(last(selected).components.flatMap(r=>r.toJSON().components).some(c=>c.label==='共有・投稿'));const opened=interaction(G,A,`schedule:${s.id}:${s.turn}:sharing`);await controller.handle(opened);assert.equal(s.view,'sharing');assert.equal(f.main.calendar(f.id).publications.length,0);await f.hub.close();});
test('sharing hub counts only this server and keeps pending posts manageable',async()=>{const f=await fixture(),a=await f.main.reserve(f.id,A,'2026-10');await f.main.complete(a,A);await f.sub.reserve(f.id,D,'2026-10');const g=guild(S,D),controller=createScheduleController({guild:g.g,store:f.sub,access:async()=>{}}),i=interaction();await controller.openAdmin(i);const s=[...controller.sessions.sessions.values()][0];await controller.handle(click(s,'calendar',[f.id]));const opened=click(s,'sharing');await controller.handle(opened);assert.match(body(opened),/共有 \*\*0件\*\*/);assert.match(body(opened),/確認待ち \*\*1件\*\*/);assert.equal(last(opened).components.flatMap(r=>r.toJSON().components).find(c=>c.label==='共有済みの投稿').disabled,false);await controller.handle(click(s,'publications'));assert.equal(s.view,'publications');assert.equal(f.sub.calendar(f.id).publications.length,1);await f.hub.close();});
test('dense publisher month stays within five rows and three buttons per row with sharing visible',async()=>{const f=await fixture();await f.main.putEvents(f.id,Array.from({length:16},(_,n)=>({...event,title:`予定${n}`})),0);const g=guild(S,D),controller=createScheduleController({guild:g.g,store:f.sub,access:async()=>{},now:()=>Date.parse('2026-10-28T12:00:00Z')}),i=interaction();await controller.openAdmin(i);const s=[...controller.sessions.sessions.values()][0],selected=click(s,'calendar',[f.id]);await controller.handle(selected);assert.equal(last(selected).components.length,5);for(const row of last(selected).components){const controls=row.toJSON().components;if(controls[0].type===2)assert.ok(controls.length<=3);}assert.equal(last(selected).components.flatMap(r=>r.toJSON().components).filter(c=>c.label==='共有・投稿').length,1);await f.hub.close();});
test('viewer publication cannot expose sharing controls or invoke the sharing hub',async()=>{const f=await fixture(),g=guild(S,D),p=await f.sub.reserve(f.id,D,'2026-10'),message=await g.c.send({components:[{components:[{toJSON:()=>({custom_id:`schedule:panel:${p}`})}]}]});await f.sub.complete(p,message.id);const controller=createScheduleController({guild:g.g,store:f.sub,access:async()=>{}}),i=interaction();await controller.openShared(i,p);const s=[...controller.sessions.sessions.values()][0];assert.equal(s.scope,'viewer');assert.ok(!last(i).components.flatMap(r=>r.toJSON().components).some(c=>c.label==='共有・投稿'));const forged=click(s,'sharing');await controller.handle(forged);assert.notEqual(s.view,'sharing');assert.match(body(forged),/管理者専用/);assert.equal(g.messages.size,1);await f.hub.close();});
test('sharing navigation does not bypass the original send preview and confirmation',async()=>{const f=await fixture(),g=guild(S,D),controller=createScheduleController({guild:g.g,store:f.sub,access:async()=>{}}),i=interaction();await controller.openAdmin(i);const s=[...controller.sessions.sessions.values()][0];await controller.handle(click(s,'calendar',[f.id]));await controller.handle(click(s,'sharing'));await controller.handle(click(s,'send'));assert.equal(g.messages.size,0);await controller.handle(click(s,'publish'));await controller.handle(click(s,'channel',[D]));assert.equal(g.messages.size,0);await controller.handle(click(s,'send'));assert.equal(g.messages.size,1);await f.hub.close();});

test('editing one of five calendars edits only its two shared posts, and full refresh reaches all ten',async()=>{
 const f=await fixture(),calendars=[f.id],servers=[];
 for(let n=1;n<5;n++)calendars.push(await f.main.create('予定表'+n));
 for(const [view,g]of [[f.main,guild(G,A)],[f.sub,guild(S,D)]]){
  const messages=[];
  for(const id of calendars){
   const pub=await view.reserve(id,g.c.id,'2026-10');
   const message=await g.c.send({components:[{components:[{toJSON:()=>({custom_id:'schedule:panel:'+pub})}]}]});
   await view.complete(pub,message.id);messages.push(message);
  }
  servers.push({guild:g.g,view,messages});
 }
 await f.hub.refresh();
 for(const s of servers)f.hub.register(s.guild.id,createScheduleController({guild:s.guild,store:s.view}).refresh);
 await f.main.putEvent(f.id,null,event);
 const result=await f.hub.refresh(f.id);
 assert.deepEqual(result,{updated:2,failed:0});
 for(const s of servers)assert.deepEqual(s.messages.map(m=>m.edits),[1,0,0,0,0]);
 assert.deepEqual(await f.hub.refresh(),{updated:10,failed:0});
 for(const s of servers)assert.deepEqual(s.messages.map(m=>m.edits),[2,1,1,1,1]);
 await f.hub.close();
});

test('in-flight refreshes merge calendar requests and replay newer commits in either calendar',async()=>{
 const f=await fixture(),other=await f.main.create('もう一つの予定表');await f.hub.refresh();
 const started=Promise.withResolvers(),gate=Promise.withResolvers(),seen=[];
 f.hub.register(S,async id=>{seen.push(id);if(seen.length===1){started.resolve();await gate.promise;}return {updated:1,failed:0};});
 const run=f.hub.refresh(f.id);await started.promise;
 assert.equal(f.hub.refresh(f.id),run);
 await f.main.putEvent(other,null,event);await f.main.putEvent(f.id,null,event);
 assert.equal(f.hub.refresh(other),run);gate.resolve();
 assert.deepEqual(await run,{updated:3,failed:0});assert.deepEqual(seen,[f.id,other,f.id]);
 await f.hub.close();
});

test('a full refresh requested during a targeted pass covers all pending calendars',async()=>{
 const f=await fixture(),started=Promise.withResolvers(),gate=Promise.withResolvers(),seen=[];
 f.hub.register(G,async id=>{seen.push(id);if(seen.length===1){started.resolve();await gate.promise;}return {updated:1,failed:0};});
 const run=f.hub.refresh(f.id);await started.promise;await f.main.putEvent(f.id,null,event);
 assert.equal(f.hub.refresh(),run);gate.resolve();await run;
 assert.deepEqual(seen,[f.id,undefined]);await f.hub.close();
});

test('publication changes target their calendars and an unscoped bulk write refreshes all panels',async()=>{
 const f=await fixture(),other=await f.main.create('別の予定表');
 const posts=[];
 for(const id of [f.id,other]){
  const pub=await f.main.reserve(id,A,'2026-10');await f.main.complete(pub,A);posts.push(pub);
 }
 await f.hub.refresh();
 const seen=[];
 f.hub.register(G,async id=>{seen.push(id);return {updated:0,failed:0};});
 await f.main.changeMonth(posts[0],'2026-09',JSON.stringify(f.main.publication(posts[0])));
 await new Promise(r=>setImmediate(r));assert.deepEqual(seen.splice(0),[f.id]);
 assert.deepEqual(await f.hub.followMonth('2026-12'),posts);
 await new Promise(r=>setImmediate(r));assert.deepEqual(seen.splice(0),[f.id,other]);
 await f.core.update(d=>{d.calendars[0].title='一括で変更';});
 await new Promise(r=>setImmediate(r));assert.deepEqual(seen,[undefined]);
 await f.hub.close();
});

async function sharedChannels(f,guildId,view,count){
 const channels=new Map(),publications=[];
 let combinedGuild;
 for(let i=0;i<count;i++){
  const channel=String(BigInt(guildId)+BigInt(i+1)),local=guild(guildId,channel);
  combinedGuild??={...local.g,channels:{fetch:async id=>channels.get(id)}};
  channels.set(channel,local.c);
  const id=await view.reserve(f.id,channel,'2026-10');
  const message=await local.c.send({components:[{components:[{toJSON:()=>({custom_id:'schedule:panel:'+id})}]}]});
  await view.complete(id,message.id);publications.push({id,message});
 }
 return {guild:combinedGuild,store:view,publications};
}

test('ten authorized publications share one monthly render while keeping distinct controls and attachments',async t=>{
 const f=await fixture();await f.main.putEvent(f.id,null,event);
 const main=await sharedChannels(f,G,f.main,5),sub=await sharedChannels(f,S,f.sub,5);await f.hub.refresh();
 const renders=[t.mock.method(f.main,'calendar'),t.mock.method(f.sub,'calendar')];
 for(const s of [main,sub])f.hub.register(s.guild.id,createScheduleController(s).refresh);
 assert.deepEqual(await f.hub.refresh(f.id),{updated:10,failed:0});
 assert.equal(renders.reduce((n,m)=>n+m.mock.callCount(),0),1);
 const attachments=[];
 for(const {id,message}of [...main.publications,...sub.publications]){
  const p=message.payload;
  assert.equal(p.components[0].toJSON().components[0].custom_id,'schedule:panel:'+id);
  assert.match(p.files[0].description,/同期する予定/);attachments.push(p.files[0]);
 }
 assert.equal(new Set(attachments).size,10);assert.equal(new Set(attachments.map(a=>a.attachment)).size,1);
 const foreign=sub.publications[0].message,unlinked=sub.publications[1].message;
 foreign.author={id:U};unlinked.components=[];
 assert.deepEqual(await f.hub.refresh(f.id),{updated:8,failed:2});assert.equal(foreign.edits,1);assert.equal(unlinked.edits,1);
 await f.hub.close();
});

test('an unversioned content edit between publication writes invalidates the monthly image and text',async()=>{
 const f=await fixture();await f.main.putEvent(f.id,null,event);
 const s=await sharedChannels(f,G,f.main,2);await f.hub.refresh();
 const [first,second]=s.publications,edit=first.message.edit.bind(first.message),revision=f.main.calendar(f.id).revision;
 first.message.edit=async payload=>{
  await edit(payload);
  await f.core.update(d=>{d.calendars[0].events[0].title='更新中に変わった予定';});
 };
 const controller=createScheduleController(s);assert.deepEqual(await controller.refresh(f.id),{updated:2,failed:0});
 assert.equal(f.main.calendar(f.id).revision,revision);
 assert.match(first.message.payload.files[0].description,/同期する予定/);
 assert.match(second.message.payload.files[0].description,/更新中に変わった予定/);
 assert.notDeepEqual(first.message.payload.files[0].attachment,second.message.payload.files[0].attachment);
 await f.hub.close();
});

test('month caching keeps calendars and months separate and retries failed builds',async()=>{
 const f=await fixture(),other=await f.main.create('別の予定表'),get=f.core.createSharedMonthCache();
 const fail=()=>{throw new Error('render');};
 assert.throws(()=>get(f.id,'2026-10',fail),/render/);
 assert.equal(get(f.id,'2026-10',()=>1),1);assert.equal(get(f.id,'2026-10',fail),1);
 assert.equal(get(f.id,'2026-11',()=>2),2);assert.equal(get(other,'2026-10',()=>3),3);
 const local=f.sub.createSharedMonthCache();assert.equal(local(f.id,'2026-10',()=>4),4);
 f.enabled(false);assert.throws(()=>local(f.id,'2026-10',fail),/登録/);
 await f.hub.close();
});
