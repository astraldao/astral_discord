import {DatabaseSync} from 'node:sqlite';
import {closeSync,constants,fchmodSync,fstatSync,lstatSync,mkdirSync,openSync} from 'node:fs';
import {dirname} from 'node:path';
import {fold,invalidScenario,scenarioId,validateRecord} from './scenario-record.js';
import {moodMatches,tasteScore} from './scenario-intent.js';
import {affinity} from './scenario-query.js';
import {starterBatches} from './scenario-starter.js';

function privateDatabase(path){
  if(path!==':memory:'){
    const directory=dirname(path);
    mkdirSync(directory,{recursive:true,mode:0o700});
    if(!lstatSync(directory).isDirectory())throw invalidScenario();
    const fd=openSync(path,constants.O_CREAT|constants.O_RDWR|constants.O_NOFOLLOW|constants.O_NONBLOCK,0o600);
    try{
      const stat=fstatSync(fd);
      if(!stat.isFile()||stat.nlink!==1)throw invalidScenario();
      fchmodSync(fd,0o600);
    }finally{closeSync(fd);}
    for(const suffix of ['-journal','-wal','-shm']){
      const stat=lstatSync(path+suffix,{throwIfNoEntry:false});
      if(stat&&(!stat.isFile()||stat.nlink!==1))throw invalidScenario();
    }
  }
  const db=new DatabaseSync(path,{allowExtension:false,enableForeignKeyConstraints:true,timeout:800});
  db.enableDefensive(true);
  db.prepare('PRAGMA trusted_schema=OFF').run();
  db.prepare('PRAGMA synchronous=FULL').run();
  db.prepare('PRAGMA secure_delete=ON').run();
  db.function('normalized',{deterministic:true},value=>typeof value==='string'?fold(value):'');
  return db;
}
export function transaction(db,operation){
  db.prepare('BEGIN IMMEDIATE').run();
  try{
    const result=operation();
    db.prepare('COMMIT').run();
    return result;
  }catch(error){db.prepare('ROLLBACK').run();throw error;}
}
export function authorizeScope(guild,user,channel){
  if(!scenarioId(guild)||!scenarioId(user)||channel!==undefined&&!scenarioId(channel))throw invalidScenario();
}
function unpack(row){
  if(!row)return null;
  // Before v8.10.1 only fixed player counts and ranges were recorded.
  const record=validateRecord({standardPlayers:null,...JSON.parse(row.body)});
  if(row.url!==record.sourceUrl||!Number.isSafeInteger(row.checked)||row.checked<0)throw invalidScenario();
  return {...record,checkedAt:row.checked};
}
const maxSaved=50;
export class ScenarioStore{
  constructor(path,{starter=true}={}){
    this.db=privateDatabase(path);
    this.starter=starter;this.seeded=new Set();
    const db=this.db;
    db.prepare(`CREATE TABLE IF NOT EXISTS scenarios (
      guild TEXT NOT NULL,url TEXT NOT NULL,body TEXT NOT NULL CHECK(json_valid(body)),checked INTEGER NOT NULL,
      PRIMARY KEY(guild,url)) STRICT`).run();
    db.prepare(`CREATE TABLE IF NOT EXISTS saved (
      guild TEXT NOT NULL,user TEXT NOT NULL,url TEXT NOT NULL,added INTEGER NOT NULL,
      PRIMARY KEY(guild,user,url),FOREIGN KEY(guild,url) REFERENCES scenarios(guild,url)) STRICT`).run();
  }
  close(){this.db.close();}
  upsert(guild,records,now){
    if(!scenarioId(guild)||!Number.isSafeInteger(now)||now<0||records.length>5)throw invalidScenario();
    const insert=this.db.prepare(`INSERT INTO scenarios(guild,url,body,checked) VALUES (?,?,?,?)
      ON CONFLICT(guild,url) DO UPDATE SET body=excluded.body,checked=excluded.checked
      WHERE excluded.checked>=scenarios.checked`);
    transaction(this.db,()=>{
      for(const raw of records){
        const record=validateRecord(raw);
        insert.run(guild,record.sourceUrl,JSON.stringify(record),now);
      }
    });
  }
  find(guild,query){
    if(!scenarioId(guild))throw invalidScenario();
    if(this.starter&&!this.seeded.has(guild)){
      for(const {records,checkedAt} of starterBatches)this.upsert(guild,records,checkedAt);
      this.seeded.add(guild);
    }
    const {filters:f,similar}=query;
    const where=['guild=?'],values=[guild];
    const and=(condition,...args)=>{where.push(condition);values.push(...args);};
    // SQL identifiers below are fixed lists, never caller-selected field names.
    if(similar)and('url<>?',similar.sourceUrl);
    for(const url of (query.exclude??[]).slice(-30))and('url<>?',url);
    for(const field of ['system','edition','setting','format','genre','theme','difficulty','keyword']){
      if(!f[field])continue;
      const key=field==='keyword'?'title':field;
      const subject=`normalized(json_extract(body,'$.${key}'))`;
      const target=fold(f[field]);
      if(!target)throw invalidScenario();
      if(field==='system')and(`${subject}=?`,target);
      else if(field==='format'&&target==='クローズド')and(`${subject}=?`,target);
      else if(field==='setting'&&['英国','米国','学園'].includes(target)){
        and(`(instr(${subject},?)>0 OR instr(${subject},?)>0)`,target,{'英国':'イギリス','米国':'アメリカ','学園':'学校'}[target]);
      }else and(`instr(${subject},?)>0`,target);
    }
    if(f.players){
      const min=f.fixed?'=':'<=',max=f.fixed?'=':'>=';
      const range=`json_extract(body,'$.minPlayers')${min}? AND json_extract(body,'$.maxPlayers')${max}?`;
      if(f.fixed||f.playersTo)and(range,f.players,f.playersTo??f.players);
      else and(`((${range}) OR json_extract(body,'$.standardPlayers')=?)`,f.players,f.players,f.players);
    }
    if(f.maxMinutes||f.minMinutes||f.mode){
      const times=[],params=[];
      for(const kind of ['voice','text','other']){
        if(f.mode&&kind!==f.mode)continue;
        const lo=`json_extract(body,'$.${kind}Min')`,hi=`json_extract(body,'$.${kind}Max')`;
        const range=[];
        if(f.minMinutes){range.push(lo+'>=?');params.push(f.minMinutes);}
        if(f.maxMinutes){range.push(hi+'<=?');params.push(f.maxMinutes);}
        times.push(`(${range.join(' AND ')||lo+' IS NOT NULL OR '+hi+' IS NOT NULL'})`);
      }
      and(`(${times.join(' OR ')})`,...params);
    }
    for(const field of ['ho','secretHo'])if(f[field]!==undefined)and(`json_extract(body,'$.${field}')=?`,Number(f[field]));
    if(f.maxLoss!==undefined)and(`(json_extract(body,'$.loss')='なし' OR
      (substr(json_extract(body,'$.loss'),-1)='%' AND CAST(json_extract(body,'$.loss') AS INTEGER)<=?))`,f.maxLoss);
    else if(f.loss==='低')and("json_extract(body,'$.loss') IN ('低','なし','0%')");
    else if(f.loss==='なし')and("json_extract(body,'$.loss') IN ('なし','0%')");
    else if(f.loss)and("json_extract(body,'$.loss')=?",f.loss);
    if(f.pc){
      const field=f.pc==='ongoingPC'?'ongoingPC':'newPC';
      and(`json_extract(body,'$.${field}') `+(f.pcRule==='可'?"IN ('可','推奨','必須')":"=?"),...(f.pcRule==='可'?[]:[f.pcRule]));
    }
    if(f.budget!==undefined)and("json_extract(body,'$.currency')='JPY' AND json_extract(body,'$.price')<=?",f.budget);
    const favorites="json_extract(body,'$.favorites')";
    if(f.popular)and(favorites+' IS NOT NULL');
    const order=f.popular?favorites+' DESC,':'';
    const {taste}=query,personal=!!(taste?.like.length||taste?.avoid.length);
    let rows=this.db.prepare(`SELECT url,body,checked FROM scenarios WHERE ${where.join(' AND ')}
      ORDER BY ${order}checked DESC,url LIMIT ?`).all(...values,personal?150:40).map(unpack);
    if(personal)rows=rows.filter(r=>!taste.avoid.some(tag=>moodMatches(r,tag)));
    if((similar||personal)&&!f.popular){
      const score=r=>affinity(r,similar)+tasteScore(r,taste)*2;
      rows.sort((a,b)=>score(b)-score(a));
    }
    return rows.slice(0,10);
  }
  list(guild,user){
    authorizeScope(guild,user);
    return this.db.prepare(`SELECT url,body,checked FROM saved JOIN scenarios USING(guild,url)
      WHERE guild=? AND user=? ORDER BY added DESC,url LIMIT ?`).all(guild,user,maxSaved).map(unpack);
  }
  save(guild,user,url,enabled,now){
    authorizeScope(guild,user);
    if(typeof enabled!=='boolean')throw invalidScenario();
    const db=this.db;
    return transaction(db,()=>{
      if(!enabled){db.prepare('DELETE FROM saved WHERE guild=? AND user=? AND url=?').run(guild,user,url);return true;}
      const count=db.prepare('SELECT count(*) AS n FROM saved WHERE guild=? AND user=? AND url<>?').get(guild,user,url);
      if(count.n>=maxSaved)return false;
      db.prepare('INSERT OR IGNORE INTO saved(guild,user,url,added) VALUES (?,?,?,?)').run(guild,user,url,now);
      return true;
    });
  }
}
