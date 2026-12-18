import test from 'node:test';
import assert from 'node:assert/strict';
import {routeDiceMessage,diceMessagePreview} from '../src/roll-route.js';
import {diceRequest,createChatDice} from '../src/chat-dice.js';
import {createBeatApiDiceJudge} from '../src/beatapi-dice.js';
const ambiguous='この1d10どうしよう';
test('ordinary prose is limited to 29 Unicode code points after stripping Discord mention IDs',()=>{
  const text='あ'.repeat(25)+'1d10';assert.equal([...text].length,29);assert.equal(routeDiceMessage(text).kind,'judge');assert.equal(routeDiceMessage('あ'+text),null);
  const emoji='😀'.repeat(25)+'1d10';assert.equal([...emoji].length,29);assert.equal(routeDiceMessage(emoji).kind,'judge');assert.equal(routeDiceMessage('😀'+emoji),null);
  for(const prefix of ['<@123456789012345678> ','<@!123456789012345678> ','<#123456789012345678> ']){const r=routeDiceMessage(prefix+text);assert.equal(r.kind,'judge');assert.equal(r.text,text);}
  assert.equal(routeDiceMessage('1d10ふってください'+ 'ね'.repeat(30)),null);
});
test('pure huge dice expressions get local bounded-limit replies rather than disappearing or reaching a judge',()=>{
  for(const text of ['100000000d100000000000000000','9'.repeat(70)+'d'+'9'.repeat(90),'1d6+'+'9'.repeat(60),'100d1000000,100d1000000,1d6']){const r=routeDiceMessage(text);assert.equal(r.kind,'local',text);assert.match(r.request.error,/最大5式・合計200個/);assert.equal(r.text,undefined);}
  assert.ok(diceRequest('100000000d100000000000000000')?.error);
  const zeros='0'.repeat(1100);assert.deepEqual(routeDiceMessage(zeros+'1d'+zeros+'10').request.rolls,[{count:1,sides:10,modifier:0}]);
});
test('obvious requests and playful quantity declarations are local, even when no AI is configured',()=>{
  for(const text of ['1D100','1d10ふって','1d10ふってくれない？','お風呂の温度は1D100度！！','!サイゼロールふって','サイゼロール','ダイス振って','サイコロふって','ロールして'])assert.equal(routeDiceMessage(text)?.kind,'local',text);
});
test('only related ambiguous candidates reach the judge; unrelated, protected and explicit nonrequests do not',()=>{
  for(const text of [ambiguous,'このサイゼロールどうする','ダイスってどうする'])assert.equal(routeDiceMessage(text)?.kind,'judge',text);
  for(const text of ['おはよう','ありがとう','手を振って','ロールケーキ食べたい','だいすきだよ','ダイスキ','サイコロジーが面白い','ロール紙を買った','ロールバックして','画面をスクロールして','ダイスケくん','a1d10abc','1d10とは？','1d10ふった','1d10ふらない','1d10ふってもいい','1d10ふってもいい？','「1d10ふって」','`1d10ふって`','||1d10ふって||','>>> 引用\n1d10ふって','[1d10](https://example.org)','https://example.org/1d10'])assert.equal(routeDiceMessage(text),null,text);
});
function fixture(content,{judge,decision=true,enabled=true,visible=true,deleted=false,edited=false,fail=false}={}){
  const replies=[],draws=[],judged=[],state={enabled,visible,deleted,edited},message={id:'source',guildId:'guild',channelId:'channel',author:{id:'user',bot:false},content},current={...message,reply:async data=>{replies.push(data);if(fail)throw new Error('unknown');}},member={user:{bot:false}},channel={guildId:'guild',isTextBased:()=>true,isThread:()=>false,permissionsFor:()=>({has:()=>state.visible}),messages:{fetch:async()=>{if(state.deleted)throw new Error('deleted');return {...current,content:state.edited?'1d10ふらない':content};}}},guild={id:'guild',members:{fetch:async()=>member,fetchMe:async()=>({})},channels:{fetch:async()=>channel}},controller=createChatDice({guild,enabled:()=>state.enabled,judge:judge??(async(text,options)=>{judged.push(text);return typeof decision==='function'?decision(state,options):decision;}),random:(min,max)=>{draws.push([min,max]);return max-1;}});return {state,message,current,replies,draws,judged,controller};
}
test('overlength and unrelated messages are completely silent while huge formulas return limit guidance without drawing',async()=>{
  for(const text of ['あ'.repeat(26)+'1d10','普通の会話です','1d10ふって'+'ね'.repeat(30)]){const f=fixture(text);await f.controller.onMessage(f.message);assert.equal(f.replies.length,0);assert.equal(f.judged.length,0);assert.equal(f.draws.length,0);}
  const huge=fixture('9'.repeat(90)+'d'+'9'.repeat(120));await huge.controller.onMessage(huge.message);assert.equal(huge.replies.length,1);assert.match(huge.replies[0].embeds[0].data.description,/1〜100個/);assert.equal(huge.judged.length,0);assert.equal(huge.draws.length,0);
});
test('an allowed ambiguous message draws only after the decision and replies once with existing nonce protection',async()=>{
  const f=fixture(ambiguous,{decision:()=>{assert.equal(f.draws.length,0);return true;}});await f.controller.onMessage(f.message);await f.controller.onMessage(f.message);assert.deepEqual(f.judged,[ambiguous]);assert.deepEqual(f.draws,[[1,11]]);assert.match(f.replies[0].embeds[0].data.title,/1D10 → 10/);assert.equal(f.replies.length,1);assert.equal(f.replies[0].nonce,'source');assert.equal(f.replies[0].enforceNonce,true);assert.deepEqual(f.replies[0].allowedMentions,{parse:[],repliedUser:false});
  for(const decision of [false,undefined,'true',1]){const g=fixture(ambiguous,{decision:()=>decision});await g.controller.onMessage(g.message);assert.equal(g.replies.length,0);assert.equal(g.draws.length,0);}
});
test('external disclosure requires current access and original source; edits, deletion, OFF and revocation suppress later replies',async()=>{
  for(const options of [{visible:false},{enabled:false},{deleted:true},{edited:true}]){const f=fixture(ambiguous,options);await f.controller.onMessage(f.message);assert.equal(f.judged.length,0);assert.equal(f.draws.length,0);}
  for(const key of ['visible','enabled','deleted','edited']){const f=fixture(ambiguous,{decision:state=>{state[key]=!['visible','enabled'].includes(key);return true;}});await f.controller.onMessage(f.message);assert.equal(f.judged.length,1,key);assert.equal(f.replies.length,0,key);assert.equal(f.draws.length,0,key);}
});
test('AI approval cannot choose a formula or disclose a Saizeriya menu without the local exclamation prefix',async()=>{
  for(const text of ['このサイゼロールどうする','この!サイゼロールお願い']){const f=fixture(text);await f.controller.onMessage(f.message);assert.equal(f.judged.length,1);assert.equal(f.draws.length,3);const d=f.replies[0].embeds[0].toJSON();assert.match(d.title,/サイゼロール → 3400/);assert.equal(!!d.url,text.includes('!'));}
  const guide=fixture('ダイスってどうする');await guide.controller.onMessage(guide.message);assert.equal(guide.draws.length,0);assert.match(guide.replies[0].embeds[0].data.description,/振りたいダイスの式/);
});
test('unknown send outcomes never retry or reroll and missing judges leave only ambiguous messages silent',async()=>{
  const f=fixture(ambiguous,{fail:true});await f.controller.onMessage(f.message);await f.controller.onMessage(f.message);assert.equal(f.replies.length,1);assert.equal(f.judged.length,1);assert.equal(f.draws.length,1);
  const g=fixture('1d10ふって');await g.controller.onMessage(g.message);assert.equal(g.judged.length,0);assert.equal(g.replies.length,1);
  const h=fixture(ambiguous);const controller=createChatDice({guild:{id:'guild'}});await controller.onMessage(h.message);assert.equal(h.replies.length,0);
});

test('the real Noul adapter and chat controller compose without sending metadata or changing the locally parsed dice',async()=>{
  let requests=0;const judge=createBeatApiDiceJudge({apiKey:'fixture-key',fetcher:async(_,options)=>{requests++;assert.deepEqual(JSON.parse(options.body).state,{text:ambiguous});return new Response(JSON.stringify({model:'jev-1.14',answers:{should_roll:{type:'noul',noul:.95}}}),{headers:{'Content-Type':'application/json'}});}});
  const f=fixture(ambiguous,{judge});await f.controller.onMessage(f.message);assert.equal(requests,1);assert.deepEqual(f.draws,[[1,11]]);assert.equal(f.replies.length,1);assert.match(f.replies[0].embeds[0].data.title,/1D10 → 10/);
});
test('fresh source and permissions gate both the paid call and each reply, including a cache hit',async()=>{
  for(const changed of ['edited','deleted','visible','enabled']){
    const update=state=>{state[changed]=['edited','deleted'].includes(changed);};
    let calls=0;
    const judge=createBeatApiDiceJudge({apiKey:'fixture-key',fetcher:async()=>{calls++;update(first.state);return new Response(JSON.stringify({model:'jev-1.14',answers:{should_roll:{type:'noul',noul:.95}}}),{headers:{'Content-Type':'application/json'}});}});
    const denied=fixture(ambiguous,{judge});update(denied.state);await denied.controller.onMessage(denied.message);assert.equal(calls,0);
    const first=fixture(ambiguous,{judge});await first.controller.onMessage(first.message);assert.equal(calls,1);assert.equal(first.draws.length,0);
    const next=fixture(ambiguous,{judge});update(next.state);await next.controller.onMessage(next.message);assert.equal(next.replies.length,0);assert.equal(next.draws.length,0);
    const allowed=fixture(ambiguous,{judge});await allowed.controller.onMessage(allowed.message);assert.equal(allowed.replies.length,1);assert.equal(calls,1);
  }
});
test('short cheers with a formula roll locally without Jev, while negations, questions and past reports do not',()=>{
  for(const input of ['いけ！1d100','いけ!1d100','行け！1D100','いっけー！1d100','1d100いけー','いけいけ1d100','せーの1d20','えいっ2d6','そりゃ！3d6','おりゃー2d6','くらえ1d10','ほい1d6','どうだ1d20','よし1d100','いざ1d100']){
    const r=routeDiceMessage(input);assert.equal(r?.kind,'local',input);assert.ok(r.request.rolls?.length,input);
  }
  for(const input of ['行けない1d100','いけない！1d100','いけ1d100って何','「いけ！1d100」']) assert.equal(routeDiceMessage(input),null,input);
  for(const input of ['それ1d100','それは1d100','さっき1d100いけた'])assert.notEqual(routeDiceMessage(input)?.kind,'local',input);
  assert.equal(routeDiceMessage('いけ！'),null);
});

test('simultaneous identical chat messages share one paid decision and roll independently against each fresh source',async()=>{
  const data=new Map(),replies=[],reads=[];
  let requests=0,draws=0,finishRequest;
  const judge=createBeatApiDiceJudge({apiKey:'fixture-key',fetcher:()=>{requests++;return new Promise(resolve=>{finishRequest=resolve;});}});
  const channel={guildId:'guild',isTextBased:()=>true,permissionsFor:()=>({has:()=>true}),messages:{fetch:async({message})=>{reads.push(message);return data.get(message);}}};
  const guild={id:'guild',members:{fetch:async()=>({user:{bot:false}}),fetchMe:async()=>({})},channels:{fetch:async()=>channel}};
  const controller=createChatDice({guild,judge,random:()=>++draws});
  const post=id=>{const message={id,content:ambiguous,channelId:'channel',guildId:'guild',author:{id:'user'+id},reply:async payload=>replies.push(payload)};data.set(id,message);return controller.onMessage(message);};
  const one=post('one'),two=post('two');await new Promise(resolve=>setImmediate(resolve));
  assert.equal(requests,1);assert.equal(draws,0);
  finishRequest(new Response(JSON.stringify({model:'jev-1.14',answers:{should_roll:{type:'noul',noul:.99}}}),{headers:{'Content-Type':'application/json'}}));
  await Promise.all([one,two]);await post('three');
  assert.deepEqual(replies.map(r=>r.nonce).sort(),['one','three','two']);
  assert.ok(replies.every(r=>r.enforceNonce&&r.failIfNotExists));
  assert.equal(new Set(replies.map(r=>r.embeds[0].data.title)).size,3);
  assert.equal(reads.filter(id=>id==='three').length,1);
  assert.equal(requests,1);assert.equal(draws,3);
});

test('clear delegated requests skip the API while permission, reports, role management and setup are silent',async()=>{
  for(const message of ['1d10ふってもらってもいい？','1d10振ってくれません？','1D10振ってもらっていいかな','1d10を振っていただけます？','1d10振ってもらってもいいですか？','1d10ふっといて！','1d10振っておいてね','1d10振ってみて','1d10で決めよう','1d10できめて！']){
    const f=fixture(message);await f.controller.onMessage(f.message);
    assert.deepEqual(f.judged,[],message);assert.deepEqual(f.draws,[[1,11]],message);assert.equal(f.replies.length,1,message);
    assert.equal(diceMessagePreview(message),'local',message);
  }
  for(const message of ['1d10ふってもいい？','1d10を振っても良い？','1d10ふって大丈夫？','1d10で7出た！','さっき1d10で3だった','1d10振ってみたよ','1d10の結果は7','1d10で7出たw','1d10振ってくれた','1d10ふったね','1d10だっけ？','1d10ふるな','1d10ふらんで','1d10ふる予定','1d10ってなに','ダイスの振り方','ロールを付与して','ロールをください','サーバーのロールって？','管理者ロールをつけて','ロールの設定','ダイスBotの設定','サイコロbotを招待','ロールをもらえますか','ロールの色','サイコロステーキ食べたい','サイゼロールのやり方']){
    const f=fixture(message);await f.controller.onMessage(f.message);
    assert.equal(routeDiceMessage(message),null,message);assert.deepEqual(f.judged,[],message);assert.equal(f.replies.length,0,message);
  }
  for(const message of ['それ1d10','この1d10どうしよう','これ1d10でどう？','1d10ふってもらうか迷う','1d10振ってもらうか迷う','このサイゼロールどうする']){
    assert.equal(routeDiceMessage(message)?.kind,'judge',message);assert.equal(diceMessagePreview(message),'judge',message);
  }
  assert.equal(routeDiceMessage('!サイゼロールふっといて').request.showMenu,true);
  assert.equal(routeDiceMessage('サイゼロールふっといて！').request.showMenu,undefined);
  assert.equal(routeDiceMessage('4d6kh3ふっといて').request.kind,'advanced');
});
test('protected URLs and Discord metadata never become a judge candidate or appear in the normalized state',async()=>{
  const sent=[],j=createBeatApiDiceJudge({apiKey:'fixture-key',fetcher:async(_,o)=>{
    sent.push(JSON.parse(o.body).state);
    return new Response(JSON.stringify({model:'jev-1.14',answers:{should_roll:{type:'noul',noul:.4}}}),{headers:{'Content-Type':'application/json'}});
  }});
  for(const message of ['HTTPS://x.y/1d10','Www.a.b/1d10','discord.gg/1d10','[1d6](www.a.b)','[1d10](HTTPS://x.y)','<:1d10:12345>','<a:1d10:12345>','</1d10:12345>','x@1d10.example','それ1d6 123456789012345678','㍿'.repeat(7)+'1d6']){
    assert.equal(routeDiceMessage(message),null,message);await j.decide(message);
  }
  assert.equal(sent.length,0);
  for(const extra of ['HTTPS://a.b/1d6','<t:1234567890:R>','<a:secret:12345>','x@secret.example','</secret:12345>','<@!123456789012345678>']){
    await j.decide('それ  １Ｄ１０ '+extra);
    assert.deepEqual(sent.at(-1),{text:'それ 1d10'});
  }
  assert.equal(sent.length,6);
});

test('every supported roll verb distinguishes requests from permission and completed actions across formula types',()=>{
  for(const expression of ['1d6','１Ｄ１０','2d6+2','4d6kh3','1d100<=40','サイゼロール','！サイゼロール']){
    for(const verb of ['振って','ふって','フッテ','回して','まわして','転がして','ころがして','ロールして','ろーるして']){
      const prefix=expression+'を'+verb;
      for(const end of ['もらってもいい？','もらっていいですか？','いただけます？','くれません？']){
        const r=routeDiceMessage(prefix+end);
        assert.equal(r?.kind,'local',prefix+end);assert.ok(!r.request.error,prefix+end);
        assert.equal(!!r.request.showMenu,expression.startsWith('！'),prefix+end);
      }
      for(const end of ['もいい？','いいですか？','も良い？','もよい？','も大丈夫？','はいけない','ほしくない','もらえない','みたよ','くれた！','もらったんだ']){
        assert.equal(routeDiceMessage(prefix+end),null,prefix+end);
      }
    }
  }
  assert.equal(routeDiceMessage('サイゼロールして もいい？'),null);
});
