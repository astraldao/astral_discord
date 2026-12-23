import {createHash} from 'node:crypto';
import {readBoundedFile} from './private-file.js';
import {safeIssue} from './scenario-failures.js';
import {invalidScenario} from './scenario-record.js';
import {authorizeScope,transaction} from './scenario-store.js';

export const defaults=Object.freeze({
  perMinute:3,userWebDaily:5,guildWebDaily:20,concurrent:2,maxWebCalls:5,budgetUSD:90,
  billingDay:1,minimumResults:3,noticeCooldownSeconds:60,outageSeconds:300,
});
const bounds={perMinute:[1,60],userWebDaily:[0,1000],guildWebDaily:[0,5000],concurrent:[1,8],maxWebCalls:[1,5],
  budgetUSD:[0,10000],billingDay:[1,31],minimumResults:[1,5],noticeCooldownSeconds:[30,3600],outageSeconds:[60,86400]};
export function scenarioLimits(value={}){
  if(!value||Array.isArray(value)||typeof value!=='object')throw invalidScenario();
  for(const [key,n] of Object.entries(value)){
    const range=Object.hasOwn(bounds,key)&&bounds[key];
    if(!range||!Number.isFinite(n)||n<range[0]||n>range[1]||
      !(key==='budgetUSD'?Number(n.toFixed(6))===n:Number.isSafeInteger(n)))throw invalidScenario();
  }
  return Object.freeze({...defaults,...value});
}
export async function readScenarioLimits(file){
  try{return scenarioLimits(JSON.parse((await readBoundedFile(file,4096)).toString('utf8')));}
  catch(error){if(error.code==='ENOENT')return defaults;throw invalidScenario();}
}
const day=86400000,offset=9*3600000;
export function billingPeriod(now,billingDay){
  const d=new Date(now+offset),y=d.getUTCFullYear(),m=d.getUTCMonth();
  const start=month=>Date.UTC(y,month,Math.min(billingDay,new Date(Date.UTC(y,month+1,0)).getUTCDate()))-offset;
  const month=now<start(m)?m-1:m;
  const today=Math.floor((now+offset)/day)*day-offset;
  return {today,tomorrow:today+day,from:start(month),until:start(month+1)};
}
export const models={terra:'gpt-6.1-terra',luna:'gpt-6-luna'};
export const outputCaps={web:6000,rank:1024,dialogue:1200,luna:64};
export const dollar=1000000000;
const searchFee=10000000;
// Standard USD in billionths per token, checked 2026-12-23.
// https://developers.openai.com/api/docs/pricing
// Each input token occupies exactly one column. Reasoning is part of output.
const prices={
  terra:[[1000,50,1250,2500,5000],[2000,100,2500,5000,7500]],
  luna:[[100,10,125,250,500],[200,20,250,500,750]],
};
const small=n=>Number.isSafeInteger(n)&&n>=0;
export function scenarioCost(kind,response){
  const u=response?.usage,detail=u?.input_tokens_details;
  const input=u?.input_tokens,cache=detail?.cached_tokens,write=detail?.cache_write_tokens??0;
  const write12=detail?.cache_write_tokens_details?.ttl_12h_tokens??0;
  const write30=detail?.cache_write_tokens_details?.ttl_30m_tokens??write-write12;
  const output=u?.output_tokens,reason=u?.output_tokens_details?.reasoning_tokens??0;
  if(!Object.hasOwn(outputCaps,kind)||![input,cache,write,write30,write12,output,reason].every(small)||
    write12+write30!==write||cache+write>input||reason>output||!Array.isArray(response.output)||
    u.total_tokens!==undefined&&u.total_tokens!==input+output)throw invalidScenario();
  const tools=response.output.filter(t=>t.type==='web_search_call');
  const count=response.tool_usage?.web_search?.num_requests;
  // The provider excludes open_page/find and discounted searches. If the billable
  // count is missing, count search actions conservatively, never search tokens again.
  const searches=count===undefined?tools.filter(t=>!['open_page','find','find_in_page'].includes(t.action?.type)).length:count;
  if(!small(searches))throw invalidScenario();
  const [normal,read,short,long,generated]=prices[kind==='luna'?'luna':'terra'][Number(input>272000)];
  const cost=(input-cache-write)*normal+cache*read+write30*short+write12*long+output*generated+searches*searchFee;
  if(!small(cost))throw invalidScenario();
  return {input,cache,write30,write12,output,reason,searches,tools:tools.length,cost};
}
export function reservation(kind,config){
  if(!Object.hasOwn(outputCaps,kind))throw invalidScenario();
  // Hosted search has variable input. Reserve a full context at long, 30m
  // write rates. Other requests are local, bounded JSON without tools (<16 KiB).
  const web=kind==='web',model=kind==='luna'?'luna':'terra';
  const rates=prices[model][Number(web)];
  return rates[2]*(web?1050000:32768)+rates[4]*outputCaps[kind]+(web?config.maxWebCalls*searchFee:0);
}
const limited=(reason,reset)=>({reason,reset});
const digest=id=>createHash('sha256').update(id).digest('hex');
export class ScenarioBudget{
  constructor(db,config){
    this.db=db;this.config=scenarioLimits(config);this.cap=Math.round(this.config.budgetUSD*dollar);
    db.prepare(`CREATE TABLE IF NOT EXISTS usage (
      id INTEGER PRIMARY KEY,at INTEGER NOT NULL,kind TEXT NOT NULL,held INTEGER NOT NULL,
      input INTEGER DEFAULT 0,cache INTEGER DEFAULT 0,write30 INTEGER DEFAULT 0,write12 INTEGER DEFAULT 0,
      output INTEGER DEFAULT 0,reason INTEGER DEFAULT 0,searches INTEGER DEFAULT 0,tools INTEGER DEFAULT 0,
      cost INTEGER DEFAULT 0,state TEXT NOT NULL DEFAULT 'pending') STRICT`).run();
    db.prepare('CREATE INDEX IF NOT EXISTS by_time ON usage(at)').run();
    db.prepare('CREATE TABLE IF NOT EXISTS recent (owner TEXT NOT NULL,at INTEGER NOT NULL) STRICT').run();
    db.prepare('CREATE TABLE IF NOT EXISTS daily (owner TEXT NOT NULL,day INTEGER NOT NULL,n INTEGER NOT NULL,PRIMARY KEY(owner,day)) STRICT').run();
    db.prepare('CREATE TABLE IF NOT EXISTS circuit (id INTEGER PRIMARY KEY,until INTEGER NOT NULL) STRICT').run();
    db.prepare('CREATE TABLE IF NOT EXISTS last_failure (id INTEGER PRIMARY KEY,at INTEGER NOT NULL,kind TEXT NOT NULL,code TEXT NOT NULL,elapsed INTEGER) STRICT').run();
    // Older releases recorded only request start and whether usage was received.
    // Keep that distinction, without inventing a diagnosis or completion time.
    db.prepare(`INSERT OR IGNORE INTO last_failure
      SELECT 1,at,kind,CASE state WHEN 'failed' THEN 'legacyBilled' ELSE 'legacyUnknown' END,NULL
      FROM usage WHERE state IN ('unknown','failed') AND kind IN ('web','rank','dialogue','luna')
      ORDER BY id DESC LIMIT 1`).run();
    // A stopped worker may have sent a request before losing its response.
    db.prepare("UPDATE usage SET state='unknown' WHERE state='pending'").run();
  }
  stats(guild,user,now){
    authorizeScope(guild,user);
    const db=this.db,period=billingPeriod(now,this.config.billingDay);
    const usage=db.prepare(`SELECT count(*) AS requests,coalesce(sum(cost),0) AS cost,coalesce(sum(held),0) AS held,
      coalesce(sum(input),0) AS input,coalesce(sum(cache),0) AS cache,coalesce(sum(write30+write12),0) AS writes,
      coalesce(sum(output),0) AS output,coalesce(sum(reason),0) AS reasoning,coalesce(sum(searches),0) AS searches,
      coalesce(sum(kind='web'),0) AS web,coalesce(sum(kind='rank'),0) AS ranks,coalesce(sum(kind='dialogue'),0) AS turns,coalesce(sum(kind='luna'),0) AS notices,
      coalesce(sum(state='unknown'),0) AS unknown FROM usage WHERE at>=? AND at<?`).get(period.from,period.until);
    const daily=owner=>db.prepare('SELECT n FROM daily WHERE owner=? AND day=?').get(owner,period.today)?.n??0;
    const until=db.prepare('SELECT until FROM circuit WHERE id=1').get()?.until??0;
    const lastFailure=db.prepare('SELECT at,kind,code,elapsed FROM last_failure WHERE id=1 AND at>=?').get(now-65*day);
    const minute=db.prepare('SELECT count(*) AS n,min(at) AS first FROM recent WHERE at>? AND owner=?').get(now-60000,digest(user));
    return {...period,...usage,lastFailure,cap:this.cap,remaining:Math.max(0,this.cap-usage.cost-usage.held),blockedUntil:until>now?until:0,
      userWeb:daily('u'+digest(user)),guildWeb:daily('g'+guild),minute:minute.n,next:minute.first+60000};
  }
  admit(guild,user,now){
    authorizeScope(guild,user);
    const db=this.db;
    return transaction(db,()=>{
      const {today}=billingPeriod(now,this.config.billingDay);
      db.prepare('DELETE FROM recent WHERE at<=?').run(now-60000);
      db.prepare('DELETE FROM daily WHERE day<?').run(today);
      db.prepare('DELETE FROM usage WHERE at<?').run(now-65*day);
      db.prepare('DELETE FROM last_failure WHERE at<?').run(now-65*day);
      const owner=digest(user);
      const {n,first}=db.prepare('SELECT count(*) AS n,min(at) AS first FROM recent WHERE owner=?').get(owner);
      if(n>=this.config.perMinute)return limited('minute',first+60000);
      db.prepare('INSERT INTO recent VALUES(?,?)').run(owner,now);
      return null;
    });
  }
  reserve(kind,guild,user,now){
    const db=this.db,c=this.config,held=reservation(kind,c);
    return transaction(db,()=>{
      const s=this.stats(guild,user,now);
      if(s.blockedUntil)return limited('outage',s.blockedUntil);
      if(held>s.remaining)return limited('budget',s.until);
      if(kind==='web'){
        if(s.userWeb>=c.userWebDaily)return limited('user',s.tomorrow);
        if(s.guildWeb>=c.guildWebDaily)return limited('guild',s.tomorrow);
        const add=db.prepare('INSERT INTO daily VALUES(?,?,1) ON CONFLICT(owner,day) DO UPDATE SET n=n+1');
        add.run('u'+digest(user),s.today);add.run('g'+guild,s.today);
      }else if(kind==='luna'){
        const previous=db.prepare("SELECT at FROM usage WHERE kind='luna' ORDER BY at DESC LIMIT 1").get();
        const until=previous&&previous.at+c.noticeCooldownSeconds*1000;
        if(until>now)return limited('cooldown',until);
      }
      const {lastInsertRowid:id}=db.prepare('INSERT INTO usage(at,kind,held) VALUES(?,?,?)').run(now,kind,held);
      return {id,held,kind,at:now};
    });
  }
  finish(ticket,bill,failed,now,issue){
    const db=this.db;
    return transaction(db,()=>{
      const changed=bill?
        db.prepare(`UPDATE usage SET held=0,input=?,cache=?,write30=?,write12=?,output=?,reason=?,searches=?,tools=?,cost=?,state=?
          WHERE id=? AND state='pending'`).run(bill.input,bill.cache,bill.write30,bill.write12,bill.output,bill.reason,bill.searches,bill.tools,bill.cost,failed?'failed':'done',ticket.id):
        db.prepare("UPDATE usage SET state='unknown' WHERE id=? AND state='pending'").run(ticket.id);
      if(changed.changes!==1)throw invalidScenario();
      if(failed){
        db.prepare('INSERT INTO circuit VALUES(1,?) ON CONFLICT(id) DO UPDATE SET until=max(until,excluded.until)').run(now+this.config.outageSeconds*1000);
        db.prepare('INSERT OR REPLACE INTO last_failure VALUES(1,?,?,?,?)').run(now,ticket.kind,safeIssue(issue),Math.max(0,now-ticket.at));
      }
    });
  }
}
