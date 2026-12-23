import {loadScenarioSearch} from './scenario-search.js';
import {createStartup} from './startup.js';
import {createScheduleHub} from './schedule-hub.js';
import {currentScheduleMonth} from './schedule-store.js';
import {Client,REST,Routes,GatewayIntentBits,Partials} from 'discord.js';
import {readFile} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {RuntimeEnvStore} from './runtime-env.js';
import {createUpdateClient} from './update-client.js';
import {createResourcePresence,updateProfileVersion} from './resource-presence.js';
import {createVoiceBenchmark} from './voice-benchmark.js';
import {createBeatApiDiceJudge} from './beatapi-dice.js';
import {configureDiceContent} from './chat-dice.js';
import {createUpdateLifecycle} from './update-lifecycle.js';
import {createSharedBotResources} from './shared-bot-resources.js';
import {createGuildRuntime} from './guild-runtime.js';
import {createServerNetwork} from './server-network.js';
import {networkGuildRoot} from './server-network-access.js';
import {ServerNetworkError} from './server-network-store.js';
import {setBotIconProvider} from './ui.js';
const env=process.env;
if(!/^\d{17,20}$/.test(env.GUILD_ID||''))throw new Error('GUILD_IDにDiscordサーバーのIDを設定してください。');
if(!env.DISCORD_TOKEN||env.DISCORD_TOKEN.startsWith('put_'))throw new Error('DISCORD_TOKENを設定してください。');
const runtimeEnv=await new RuntimeEnvStore('data/runtime-env.json',{base:env}).load();runtimeEnv.apply(env);
const client=new Client({rest:{retries:0,timeout:15000},intents:[GatewayIntentBits.Guilds,GatewayIntentBits.GuildVoiceStates,GatewayIntentBits.GuildMessages,...(env.ASTRAL_BACKUP_TTS==='1'?[GatewayIntentBits.MessageContent]:[])],partials:[Partials.Message,Partials.Channel],presence:{status:env.ASTRAL_UPDATING==='1'||env.ASTRAL_RESTARTING==='1'?'dnd':'idle'}});
const botVersion=JSON.parse(await readFile(new URL('../package.json',import.meta.url),'utf8')).version;
const resourcePresence=createResourcePresence(client,{version:botVersion,updating:env.ASTRAL_UPDATING==='1',restarting:env.ASTRAL_RESTARTING==='1'});
setBotIconProvider(()=>client.user?.displayAvatarURL({extension:'png',size:64}));
const updateClient=createUpdateClient({version:botVersion}),startup=createStartup({primary:env.GUILD_ID,registered:()=>network?.ids()??[],load:loadRuntime,begin,onIssue:startupWarning});
const {runtimes,ensure:ensureRuntime,ready}=startup;
let network,initialMonth;
const scheduleHub=createScheduleHub({primary:env.GUILD_ID,registered:id=>network?.ids().includes(id)===true});
// Shared calendar posts follow the Japan-time month; the store skips the write when nothing is behind.
let monthTimer;const followMonth=()=>{if(!ready())return;void scheduleHub.followMonth(currentScheduleMonth()).catch(()=>console.warn('共有予定表の月の自動更新を確認してください。'));};
const sharedResources=createSharedBotResources();
const readingActive=()=>[...runtimes.values()].some(r=>r.readingActive());
const voiceBusy=()=>sharedResources.imageBusy||[...runtimes.values()].some(r=>r.voiceBusy());
const globalBusy=()=>startup.busy||network?.busy||sharedResources.busy||[...runtimes.values()].some(r=>r.busy())||resourcePresence.activeCount>1;
const voiceProbe=createVoiceBenchmark({version:botVersion,onDiagnostic:info=>console.warn('速度測定の操作:',`v${botVersion}`,JSON.stringify(info)),canStart:()=>{if(globalBusy()||voiceBusy())throw new ServerNetworkError('別サーバーを含む操作が進行中です。完了後に測定してください。');},activity:()=>resourcePresence.activity()});
const scenarioSearch=await loadScenarioSearch(env);
const diceJudge=createBeatApiDiceJudge({apiKey:env.BEATAPI_API_KEY,model:env.BEATAPI_JEV_MODEL,paidFallback:env.BEATAPI_JEV_PAID_FALLBACK});
async function loadRuntime(id){
 const guild=await client.guilds.fetch(id);
 return createGuildRuntime({client,guild,root:networkGuildRoot(env.GUILD_ID,id),env,runtimeEnv,resourcePresence,updateClient,diceJudge,scenarioSearch,voiceProbe,botVersion,network,globalBusy,voiceBusy,readingActive,sharedResources,scheduleHub,initialMonth:()=>initialMonth});
}
function startupWarning(kind){
 console.warn(({panels:'設置済みパネルの権限と投稿を動作診断で確認してください。',profile:'プロフィール更新を確認してください。',month:'共有予定表の月の自動更新を確認してください。',sub:'サブサーバーの初期化を確認してください。',network:'スレッド同期の状態を確認してください。'})[kind]??'起動時の処理を確認してください。');
}
function begin(background){
 resourcePresence.start();
 initialMonth=background('month',()=>scheduleHub.prepareMonth(currentScheduleMonth()));
 background('profile',()=>updateProfileVersion(client.application,botVersion,ready));
 background('network',()=>network.start());
 monthTimer=setInterval(followMonth,600000);monthTimer.unref?.();
 console.log(`準備完了: ${client.user.tag} / v${botVersion} / ${network.ids().length}サーバー登録`);
}
client.once('clientReady',async()=>{try{
 network=await createServerNetwork({client,primary:env.GUILD_ID,ensureRuntime,onDiagnostic:info=>console.warn('サーバー連携:',`v${botVersion}`,JSON.stringify(info)),activity:()=>resourcePresence.activity(),enabled:()=>ready()&&client.options.intents.has(GatewayIntentBits.MessageContent)});
 await scheduleHub.load();
 if(!await startup.prepare())return;
 if(env.ASTRAL_SUPERVISED!=='1')startup.activate();
 if(process.connected)process.send({type:'worker-ready'});
 }catch(e){console.error('初期設定:',e.code??e.name);resourcePresence.stop();client.destroy();process.exitCode=1;}});
client.on('interactionCreate',i=>{void startup.interact(i).catch(()=>console.warn('操作の受け付けを確認してください。'));});
const route=(id,method,...args)=>runtimes.get(id)?.[method](...args);
const safely=promise=>{void Promise.resolve(promise).catch(()=>{});};
client.on('messageCreate',m=>{if(ready()&&!route(m.guildId,'message',m))safely(network.mirror.message(m));});
client.on('messageUpdate',(_before,after)=>{if(ready())safely(network.mirror.message(after));});
client.on('messageDelete',m=>{if(ready())safely(network.mirror.remove(m));});
client.on('messageDeleteBulk',messages=>{if(ready())safely(network.mirror.removeBulk(messages));});
client.on('threadCreate',t=>{if(ready())safely(network.mirror.thread(t));});
client.on('threadUpdate',(_before,t)=>{if(t.archived||t.locked)route(t.guildId,'threadClosed',t.id);if(ready())safely(network.mirror.thread(t));});
client.on('threadDelete',t=>{route(t.guildId,'threadClosed',t.id);if(ready())safely(network.mirror.thread(t,true));});
client.on('channelUpdate',(_before,c)=>route(c.guildId,'revalidate',{channel:c}));
client.on('channelDelete',c=>{route(c.guildId,'channelDelete',c);if(ready())safely(network.mirror.channelDelete(c));});
client.on('guildMemberUpdate',(_before,m)=>route(m.guild.id,'revalidate',{member:m}));
client.on('roleUpdate',(_before,r)=>route(r.guild.id,'revalidate'));
client.on('roleDelete',r=>route(r.guild.id,'revalidate'));
client.on('voiceStateUpdate',(before,after)=>route(after.guild.id,'voice',before,after));
client.on('error',e=>console.error('Discord接続:',e.code??e.name));
function freeze(){startup.freeze();clearInterval(monthTimer);resourcePresence.stop();voiceProbe.close();network?.freeze();}
async function drain(){await startup.drain();await network?.drain();await scheduleHub.close();scenarioSearch?.close();await runtimeEnv.tail;updateClient.close();await client.destroy();}
if(env.ASTRAL_SUPERVISED==='1'&&process.connected){const lifecycle=createUpdateLifecycle({snapshot:()=>runtimeEnv.snapshot().running,accept:m=>m.runtimeRevision===undefined||m.runtimeRevision===runtimeEnv.snapshot().revision,busy:()=>startup.busy||!!network?.busy||resourcePresence.activeCount>0||[...runtimes.values()].some(r=>r.busy()),freeze,drain,send:(m,done)=>process.send(m,done??(()=>{})),exit:code=>process.exit(code)});
 process.on('message',m=>{if(m?.type==='update-presence'){resourcePresence.setUpdating(m.updating);resourcePresence.setRestarting(!!m.restarting);return;}if(m?.type==='activate')startup.activate();else void lifecycle(m);});}
for(const signal of ['SIGTERM','SIGINT'])process.once(signal,()=>{freeze();const force=setTimeout(()=>process.exit(0),12000);force.unref();void(async()=>{while(resourcePresence.activeCount>0)await delay(50);await drain();process.exit(0);})().catch(()=>process.exit(1));});
const fullDiceContent=await configureDiceContent(client,()=>new REST({timeout:3000,retries:0}).setToken(env.DISCORD_TOKEN).get(Routes.oauth2CurrentApplication()));
if(!fullDiceContent)console.info('通常投稿のダイス返信・スレッド同期・メンション不要のシナリオ相談にはMessage Content Intentを有効化して再起動してください。');
client.login(env.DISCORD_TOKEN).catch(e=>{console.error('ログイン:',e.code??e.name);process.exitCode=1;});
