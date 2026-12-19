import {ScheduleStore} from './schedule-store.js';
import {ScheduleError} from './schedule-errors.js';
const mutations=['create','rename','putEvent','putEvents','importEvents','removeEvent','setEventColor','shiftEvents','restoreHistory','clearHistory'];
const publicationMethods=['complete','changeMonth','cancelPending','unpublish'];
export function createScheduleHub({primary,path='data/schedules.json',registered=id=>id===primary,core=new ScheduleStore(path)}={}){
 const views=new Map(),refreshers=new Map(),allCalendars=Symbol('all calendars');
 let pending=new Set(),running,active=null,closed=false;
 const belongs=(p,guild)=>(p.guildId??primary)===guild;
 const assertGuild=guild=>{if(closed||!registered(guild))throw new ScheduleError('予定表の同期先が登録されていません。');};
 async function flush(){
  let updated=0,failed=0;
  try{
   while(!closed&&(pending===allCalendars||pending.size)){
    running=pending;pending=new Set();
    const readMonth=core.createSharedMonthCache();
    for(const [guild,fn]of refreshers)for(const id of running===allCalendars?[undefined]:running){
     if(!registered(guild))continue;
     try{const result=await fn(id,readMonth);updated+=result.updated;failed+=result.failed;}catch{failed++;}
    }
   }
   return {updated,failed};
  }finally{running=undefined;active=null;}
 }
 function request(ids,changed=false){
  if(closed)return Promise.resolve({updated:0,failed:0});
  if(ids===allCalendars){if(changed||running!==allCalendars)pending=allCalendars;}
  else if(pending!==allCalendars){
   // A committed edit needs a fresh pass even if an older rendering is in flight.
   for(const id of ids)if(changed||running!==allCalendars&&!running?.has(id))pending.add(id);
  }
  return active??=Promise.resolve().then(flush);
 }
 const refresh=id=>request(id?[id]:allCalendars);
 core.changed=(ids=allCalendars)=>{if(ids===allCalendars||ids.length)void request(ids,true).catch(()=>{});};
 function view(guild){assertGuild(guild);if(views.has(guild))return views.get(guild);
  const check=fn=>async()=>{assertGuild(guild);await fn?.();assertGuild(guild);};
  const scope=c=>({...c,publications:c.publications.filter(p=>belongs(p,guild))});
  const result={readOnly:guild!==primary,get tail(){return core.tail;},metadata(id){assertGuild(guild);return core.metadata(id).map(scope);},calendar(id){assertGuild(guild);return scope(core.calendar(id));},publication(id){assertGuild(guild);const p=core.publication(id);if(!belongs(p,guild))throw new ScheduleError('このサーバーの共有投稿ではありません。');return p;},reserve(id,channel,month,fn){return core.reserve(id,channel,month,check(async()=>{if(result.metadata(id)[0].publications.length>=5)throw new ScheduleError('このサーバーの共有投稿は予定表ごとに5件までです。');await fn?.();}),guild);}};
  result.highlights=(id,now)=>{assertGuild(guild);return core.highlights(id,now);};
  result.agendaWindow=(id,from,until)=>{assertGuild(guild);return core.agendaWindow(id,from,until);};
  result.createSharedMonthCache=()=>{
   assertGuild(guild);const read=core.createSharedMonthCache();
   return (id,month,build)=>{assertGuild(guild);return read(id,month,build);};
  };
  for(const name of mutations)result[name]=(...args)=>{if(guild!==primary)return Promise.reject(new ScheduleError('予定の編集はメインサーバーで行ってください。'));const count=core[name].length-1,fn=args[count],params=Array.from({length:count},(_,n)=>args[n]);return core[name](...params,check(fn));};
  for(const name of publicationMethods)result[name]=(...args)=>{const count=core[name].length-1,fn=args[count],params=Array.from({length:count},(_,n)=>args[n]);return core[name](...params,check(async()=>{result.publication(args[0]);await fn?.();}));};
  views.set(guild,result);return result;
 }
 return {get busy(){return !!active;},async load(){await core.load();return this;},view,refresh,
 // Each activated guild refreshes all posts after this initial pass.
 // A second edit per moved calendar here would duplicate the upload.
 prepareMonth(month){if(closed)return Promise.resolve([]);return core.followMonth(month,undefined,{notify:false});},
 followMonth(month){if(closed)return Promise.resolve([]);return core.followMonth(month);},register(guild,fn){assertGuild(guild);refreshers.set(guild,fn);return ()=>{if(refreshers.get(guild)===fn)refreshers.delete(guild);};},async close(){closed=true;core.changed=null;await core.tail;await active;}};
}
