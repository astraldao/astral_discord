import {MessageFlags} from 'discord.js';
import {themed} from './ui.js';
const {payload}=themed('menu');

// Only the main runtime gates worker-ready. Public refreshes and the optional
// guild must wait for confirmation from the supervisor that this worker won.
export function createStartup({primary,registered,load,begin=()=>{},onIssue=()=>{}}){
  let phase='loading';
  const runtimes=new Map(),opening=new Map(),work=new Set(),failed=new Set();
  const ready=()=>phase==='active';
  const known=id=>id===primary||registered().includes(id);
  function background(kind,fn){
    const task=Promise.resolve().then(()=>ready()?fn():undefined).catch(()=>onIssue(kind)).finally(()=>work.delete(task));
    work.add(task);return task;
  }
  function start(runtime){
    runtime.activate();
    background('panels',()=>runtime.refresh());
  }
  function ensure(id){
    if(phase==='stopping'||!known(id))return Promise.reject(new Error('サーバーを利用できません。'));
    if(runtimes.has(id))return Promise.resolve(runtimes.get(id));
    if(opening.has(id))return opening.get(id);
    failed.delete(id);
    const job=Promise.resolve().then(async()=>{
      if(phase==='stopping'||!known(id))throw new Error('サーバーを利用できません。');
      const runtime=await load(id);
      if(phase==='stopping'||!known(id)){
        runtime.freeze();await runtime.drain();
        throw new Error('サーバーを利用できません。');
      }
      runtimes.set(id,runtime);if(ready())start(runtime);
      return runtime;
    }).catch(error=>{if(known(id))failed.add(id);throw error;}).finally(()=>opening.delete(id));
    opening.set(id,job);return job;
  }
  async function prepare(){
    if(phase!=='loading')return false;
    await ensure(primary);
    if(phase!=='loading')return false;
    phase='prepared';return true;
  }
  function activate(){
    if(phase!=='prepared')return false;
    phase='active';
    for(const runtime of runtimes.values())start(runtime);
    begin(background);
    for(const id of registered())if(id!==primary)background('sub',()=>ensure(id));
    return true;
  }
  async function interact(i){
    if(!i.guildId||phase==='stopping'||!known(i.guildId))return;
    const runtime=runtimes.get(i.guildId);
    if(ready()&&runtime)return runtime.interaction(i);
    if(i.deferred||i.replied||i.responded)return;
    try{
      if(i.isAutocomplete?.())return await i.respond([]);
      if(!i.isRepliable?.())return;
      const unavailable=i.guildId!==primary&&failed.has(i.guildId);
      const msg=unavailable?'このサーバーの準備を完了できませんでした。メインサーバーの管理者に「サーバー連携」の確認を依頼してください。':
        'まだ操作を実行していません。少し待ってから /menu または /admin を開き直してください。';
      await i.reply({...payload(unavailable?'サーバー連携を確認してください':'Botを起動しています',msg,{state:'warning'}),flags:MessageFlags.Ephemeral});
    }catch{/* Discord may already have expired this interaction. Never retry it. */}
  }
  function freeze(){
    if(phase==='stopping')return;
    phase='stopping';for(const runtime of runtimes.values())runtime.freeze();
  }
  async function drain(){
    await Promise.allSettled([...opening.values(),...work]);
    await Promise.all([...runtimes.values()].map(r=>r.drain()));
  }
  return {runtimes,ready,ensure,prepare,activate,interact,freeze,drain,
    get busy(){return opening.size>0||work.size>0;}};
}

const panelNames={lobby:'入室',schedule:'予定表',characters:'キャラシ'};
const valid=n=>Number.isSafeInteger(n)&&n>=0&&n<=86400000;
export function safeStartup(input){
  if(!valid(input?.readyMs)||!['running','complete'].includes(input.state))return null;
  if(!Array.isArray(input.issues)||input.issues.length>3||!input.issues.every(key=>typeof key==='string'&&Object.hasOwn(panelNames,key)))return null;
  if(input.state==='complete'&&!valid(input.panelMs))return null;
  return {readyMs:input.readyMs,state:input.state,issues:[...new Set(input.issues)],...(input.state==='complete'?{panelMs:input.panelMs}:{})};
}
export function startupLine(input){
  const s=safeStartup(input);if(!s)return '';
  const info=s.state==='running'?'確認中':s.issues.length?`要確認 · ${s.issues.map(key=>panelNames[key]).join('・')}`:`完了 ${s.panelMs}ms`;
  return `**起動から操作受付まで** ${s.readyMs}ms\n**起動時のパネル確認** ${info}`;
}
// Keep startup work serial inside each guild. A missing lobby must not prevent
// publishing the new calendar/character panel layout on an existing server.
export function createPanelStartup({lobby,schedule,characters,now=()=>performance.now()}){
  const tasks={lobby,schedule,characters};
  let result=null,work,stopped=false;
  function activate(){if(!stopped&&!result)result={readyMs:Math.max(0,Math.round(now())),state:'running',issues:[]};}
  function refresh(){
    if(stopped||!result)return Promise.resolve();
    return work??=Promise.resolve().then(async()=>{
      const start=now();
      for(const [key,fn] of Object.entries(tasks)){
        if(stopped)return;
        try{if((await fn())?.failed)result.issues.push(key);}catch{result.issues.push(key);}
      }
      result.state='complete';result.panelMs=Math.max(0,Math.round(now()-start));
      if(result.issues.length)throw new Error('設置済みパネルを確認してください。');
    });
  }
  return {activate,refresh,snapshot:()=>safeStartup(result),stop(){stopped=true;}};
}
