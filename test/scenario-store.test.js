import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,stat,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {canonicalSource,validateRecord,validateCatalog} from '../src/scenario-record.js';
import {ScenarioStore} from '../src/scenario-store.js';
import {parseScenarioQuery as parse,similarQuery} from '../src/scenario-query.js';
import {owner,other,sub,start,item,link} from './helpers/scenarios.js';

function memory(t,rows=[]){
  const db=new ScenarioStore(':memory:',{starter:false});
  t.after(()=>db.close());db.upsert(owner.guild,rows,start);
  return db;
}
test('a new guild can immediately find checked BOOTH listings without a key and an unspecified edition stays unknown',t=>{
  const db=new ScenarioStore(':memory:');t.after(()=>db.close());
  const find=s=>db.find(owner.guild,parse(s));
  const [r]=find('3人でボイセ、8時間以内のシティ');
  assert.equal(r.title,'星の神話、エンドロール');assert.equal(r.edition,null);
  assert.equal(r.voiceMin,360);assert.equal(r.price,600);assert.equal(r.spll,'107588');
  assert.deepEqual(find('3PLのCoC6版'),[]);
  assert.equal(find('ＣｏＣ６　２ＰＬ、秘匿あり、無料')[0].title,'煉瓦と硝子（無料版）');
  assert.equal(find('CoC7版で2人')[0].title,'白百合の殻');
  assert.deepEqual(find('2名でテキセ、6〜8時間'),[]);
  assert.equal(find('「星の神話、エンドロール」')[0].title,r.title);
});
test('normalized shop URL, language and tracking variants share one product and third-party references stay separate',t=>{
  const record=item(401,{sourceUrl:'https://shop.booth.pm/items/401?utm_medium=link',saleUrl:'https://booth.pm/en/items/401/#section',
    referenceUrl:'https://x.com/writer/status/12345678901234567'});
  const urls=new Set([link(401),'https://x.com/i/status/12345678901234567']);
  const [row]=validateCatalog({items:[record,{...record,sourceUrl:link(401)}]},urls);
  assert.equal(row.sourceUrl,row.saleUrl);assert.equal(row.referenceUrl,'https://x.com/i/status/12345678901234567');
  assert.throws(()=>validateCatalog({items:[record]},new Set([link(401)])));
  assert.throws(()=>validateRecord({...record,saleUrl:link(402)}));
  const db=memory(t,[record]);db.upsert(owner.guild,[item(401,{price:700})],start+1000);db.upsert(owner.guild,[record],start);
  const items=db.find(owner.guild,parse('CoC'));assert.equal(items.length,1);assert.equal(items[0].price,700);
  assert.equal(items[0].checkedAt,start+1000);
});
test('malformed, off-domain, credential, local, redirect, Unicode and path-confusion links never become sources',()=>{
  for(const v of ['http://booth.pm/ja/items/12','https://booth.pm.evil.example/items/2','https://booth.pm@elsewhere.test/items/1',
    'https://booth.pm:80/items/1','https://booth.pm/ja/items/12/../23','https://booth.pm/ja/items/%31','https://booth.pm/ja/items/1\\extra',
    'https://booth.pm/ja/items/1)@here','https://ｂooth.pm/ja/items/1','https://127.0.0.1/test','file:///etc/hosts','javascript:alert(1)',
    'https://trpgsession.com/session-detail.php?s=12345&to=elsewhere','https://x.com/alice/status/9'])assert.equal(canonicalSource(v),null,v);
  assert.equal(canonicalSource('https://booth.pm/ja/items/12?next=other'),link(12));
  assert.throws(()=>validateRecord(item(1,{sourceUrl:'https://trpgsession.com/session-detail.php?s=300003333'})));
});
test('only public, typed facts survive; unknown items are null not zero and multi-record writes are atomic',t=>{
  const db=memory(t,[item()]);
  for(const bad of [{role:'admin'},{price:null},{price:-1},{ho:'true'},{secretHo:true,ho:false},{minPlayers:4},{maxPlayers:1.5},
    {textMin:120,textMax:45},{spll:'BAD'},{newPC:'必須',ongoingPC:'可'},{summary:'未確認'},{loss:'たぶん低い'},
    {title:'作品'.repeat(50)},{author:''},{difficulty:{a:1}},{price:'0'},{saleUrl:'https://example.org/book'}]){
    assert.throws(()=>db.upsert(owner.guild,[item(8),item(9,bad)],start+1));
  }
  const [r]=db.find(owner.guild,parse('CoC'));assert.equal(r.textMax,null);assert.equal(r.spll,null);
  assert.equal(db.find(owner.guild,parse('CoC')).length,1);
  assert.throws(()=>validateCatalog({items:[r]},new Set([r.sourceUrl])));
});
test('a conversation can narrow and relax conditions, and time, price and player ranges require real coverage',t=>{
  const db=memory(t,[item(1),item(2,{price:null,currency:null,minPlayers:3,voiceMax:480,edition:null}),
    item(3,{minPlayers:2,maxPlayers:2,price:0,secretHo:false,ongoingPC:'不可',newPC:'必須',loss:'低'})]);
  const urls=q=>db.find(owner.guild,q).map(r=>r.sourceUrl);
  const base=parse('クトゥルフで２〜３人が遊べるシティ、ミステリー希望');
  assert.deepEqual(urls(base),[link(1)]);
  const changed=parse('じゃあ二人で秘匿HOなし、無料',base.filters);
  assert.deepEqual(urls(changed),[link(3)]);assert.equal(changed.filters.system,'CoC');
  assert.deepEqual(urls(parse('継続探索者OK',changed.filters)),[]);
  assert.deepEqual(urls(parse('3PL固定',base.filters)),[link(2)]);
  assert.deepEqual(urls(parse('やっぱりボイセ3時間までで',base.filters)),[link(1)]);
  assert.deepEqual(urls(parse('新規推奨でロスト条件付き、600円以下')),[link(1)]);
  assert.deepEqual(urls(parse('継続可で、3PL、価格は不問',changed.filters)),[]);
  assert.deepEqual(urls(parse('新規必須、3時間以内、低ロスト')),[link(3)]);
  assert.deepEqual(urls(parse('600円未満')),[link(3)]);
  assert.deepEqual(urls(parse('現代日本、時間指定なし、予算不問',{maxMinutes:30,budget:0})),[link(1),link(2),link(3)]);
});
test('no unsupported popularity sorting and a similar query excludes the original',t=>{
  const db=memory(t,[item(11),item(12,{favorites:2}),item(13,{favorites:16})]);
  assert.deepEqual(db.find(owner.guild,parse('人気順')).map(r=>r.favorites),[16,2]);
  assert.equal(parse('最近の話題作').latest,true);assert.equal(parse('最近の話題作').filters.popular,undefined);
  const list=db.find(owner.guild,similarQuery(item(11),{keyword:'夜風'}));assert.equal(list.length,2);
  assert.ok(!list.some(r=>r.sourceUrl===link(11)));
});
test('parameter binding isolates guilds, refuses invalid ids, and never interprets a title as SQL',t=>{
  const db=memory(t,[item()]);
  assert.deepEqual(db.find(sub.guild,parse('CoC')),[]);
  assert.throws(()=>db.save(owner.guild,"' OR 1=1",link(1234),true,start));
  assert.throws(()=>db.list({},owner.user));assert.throws(()=>db.find('wrong',parse('CoC')));
  assert.deepEqual(db.find(owner.guild,{filters:{keyword:"x' or 1=1; --"}}),[]);
  assert.equal(db.find(owner.guild,parse('CoC')).length,1);
});
test('bookmarks follow updates, are idempotent and do not cross server or user boundaries',t=>{
  const db=memory(t,[item()]);
  for(let n=0;n<2;n++)assert.equal(db.save(owner.guild,owner.user,link(1234),true,start),true);
  assert.equal(db.list(owner.guild,owner.user).length,1);
  db.upsert(owner.guild,[item(1234,{price:400})],start+1);
  assert.equal(db.list(owner.guild,owner.user)[0].price,400);
  assert.deepEqual(db.list(sub.guild,owner.user),[]);assert.deepEqual(db.list(owner.guild,other.user),[]);
  db.save(owner.guild,other.user,link(1234),false,start);
  assert.equal(db.list(owner.guild,owner.user).length,1);
  db.save(owner.guild,owner.user,link(1234),false,start);
  assert.deepEqual(db.list(owner.guild,owner.user),[]);
});
test('disk storage survives reopen without overwriting a verified update and rejects links to unrelated files',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'scenarios-')),path=join(dir,'catalog.sqlite');
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const db=new ScenarioStore(path);
  db.upsert(owner.guild,[item(647539)],start);
  db.save(owner.guild,owner.user,link(647539),true,start);
  db.close();
  assert.equal((await stat(path)).mode&0o777,0o600);
  const reopened=new ScenarioStore(path);t.after(()=>reopened.close());
  reopened.find(owner.guild,parse('CoC'));
  assert.equal(reopened.list(owner.guild,owner.user)[0].title,'夜風の手紙647539');
  await writeFile(join(dir,'target'),'unrelated');await symlink(join(dir,'target'),join(dir,'link'));
  assert.throws(()=>new ScenarioStore(join(dir,'link')));assert.equal(await readFile(join(dir,'target'),'utf8'),'unrelated');
});

test('natural negatives, mixed hour/minute lengths, written digits and percentage upper bounds stay conservative',t=>{
  assert.deepEqual(parse('秘匿HOがなくてロストもない').filters,{secretHo:false,loss:'なし'});
  assert.deepEqual(parse('CoC第六版を三人で。ボイス1時間30分以内').filters,
    {system:'CoC',players:3,edition:'6版',mode:'voice',maxMinutes:90});
  assert.equal(parse('２人から４人、時間は３０分').filters.playersTo,4);
  assert.equal(parse('もっと短い方がいい',{maxMinutes:150}).filters.maxMinutes,149);
  assert.equal(parse('ホラーは苦手な3人用'),null);
  assert.equal(parse('３人で日本語版を遊ぶ').filters.setting,undefined);
  const db=memory(t,['5%','15%','なし','低',null].map((loss,n)=>item(n+1,{loss,lossCondition:null})));
  const f=parse('ロスト率15%未満で');
  assert.deepEqual(db.find(owner.guild,f).map(r=>r.loss),['5%','なし']);
  assert.deepEqual(db.find(owner.guild,parse('ロスト率は10%以下',f.filters)).map(r=>r.loss),['5%','なし']);
  assert.equal(db.find(owner.guild,parse('ロスト率は不問',f.filters)).length,5);
  assert.throws(()=>validateCatalog({items:[item(401),item(401,{price:100})]},new Set([link(401)])));
});

test('a stated standard 10PL is neither a fixed table nor a range; new starters do not replace newer facts',t=>{
  const store=new ScenarioStore(':memory:');t.after(()=>store.close());
  const find=s=>store.find(owner.guild,parse(s));
  const ten=find('10人');
  assert.equal(ten.length,2);
  assert.equal(find('10PL固定')[0].sourceUrl,link(7690106));assert.equal(find('10PL固定').length,1);
  const [coc]=find('10PLの無料CoC');
  assert.equal(coc.standardPlayers,10);assert.equal(coc.minPlayers,null);assert.equal(coc.maxPlayers,null);
  assert.equal(find('「10-M-Carnaval」')[0].sourceUrl,link(6717963));
  assert.equal(find('「アイドル-総選挙前夜の悲劇-」')[0].sourceUrl,link(7690106));
  assert.equal(coc.title,'10-M-Carnaval');assert.equal(coc.edition,null);
  assert.equal(find('9〜10人').length,0);assert.equal(find('10PLのCoC6版').length,0);
  assert.throws(()=>validateRecord(item(45,{standardPlayers:2})));
  assert.throws(()=>validateRecord(item(45,{standardPlayers:0,minPlayers:null,maxPlayers:null})));
  const current=item(6717963,{minPlayers:10,maxPlayers:10,price:25});
  store.upsert(sub.guild,[current],start);
  const [kept]=store.find(sub.guild,parse('10PLのCoC'));assert.equal(kept.checkedAt,start);assert.equal(kept.price,25);
});
