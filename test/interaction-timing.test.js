import test from 'node:test';
import assert from 'node:assert/strict';
import {ButtonStyle,ButtonBuilder,ActionRowBuilder} from 'discord.js';
import {createInteractionTiming,safeInteractionTiming,interactionSummary} from '../src/interaction-timing.js';
import {diagnosticsScreen,createDiagnostics} from '../src/diagnostics.js';
import {mainMenuScreen} from '../src/main-menu.js';
import {adminScreen} from '../src/admin.js';

function fixture(){
  let time=0;
  const stats=createInteractionTiming({now:()=>time,wall:()=>7000+time});
  return {stats,tick:ms=>time+=ms};
}
test('defer, modal and first visible response have independent monotonic timings and preserve the original SDK binding and return values',async()=>{
  const {stats,tick}=fixture(),edits=[];
  const i={createdTimestamp:6960,user:{id:'PRIVATE_USER'},token:'PRIVATE_TOKEN',customId:'PRIVATE_VALUE',
    async deferReply(){assert.equal(this,i);tick(10);return 1;},
    async editReply(v){assert.equal(this,i);edits.push(v);tick(20);return 2;},
  };
  const end=stats.observe(i,'vc');tick(5);
  assert.equal(await i.deferReply(),1);
  const b=new ButtonBuilder().setCustomId('PRIVATE_CONTROL').setLabel('次のページ').setStyle(ButtonStyle.Secondary);
  tick(30);assert.equal(await i.editReply({components:[new ActionRowBuilder().addComponents(b)]}),2);
  tick(80);await i.editReply({content:'PRIVATE_TEXT'});end();end();
  assert.equal(edits.length,2);assert.ok(b.toJSON().emoji);
  const d=stats.snapshot();
  assert.equal(d.count,1);assert.equal(d.age.median,40);assert.equal(d.before.median,5);assert.equal(d.ack.p95,15);assert.equal(d.display.median,65);
  assert.equal(d.groups[0].feature,'voice');assert.doesNotMatch(JSON.stringify(d),/PRIVATE/);
  const form={async showModal(){tick(30);}};const finish=stats.observe(form,'schedule');
  tick(100);await form.showModal();finish();
  assert.equal(stats.snapshot().display.p95,130);assert.equal(stats.snapshot().display.median,98);
  assert.equal(stats.snapshot().groups[0].feature,'schedule');assert.equal(stats.snapshot().age.count,1);
});
test('terminal callback errors are counted once and cannot cause a controller to retry a reply',async()=>{
  const {stats,tick}=fixture();
  for(const code of [10062,40060]){
    let sends=0;
    const i={async deferUpdate(){sends++;tick(200);throw Object.assign(Error('PRIVATE_PATH'),{code});},async reply(){sends++;},async followUp(){sends++;}};
    const finish=stats.observe(i,'game');
    await assert.rejects(i.deferUpdate(),{code});await assert.rejects(i.reply({}),{code});await assert.rejects(i.followUp({}),{code});
    finish();assert.equal(sends,1);
  }
  const failure={async reply(){throw Error('PRIVATE_OTHER');}};
  const finish=stats.observe(failure,'SECRET');await assert.rejects(failure.reply());finish();
  const d=stats.snapshot();
  assert.equal(d.count,3);assert.equal(d.failed,3);assert.equal(d.expired,1);assert.equal(d.duplicate,1);
  assert.equal(d.ack,null);assert.equal(d.display,null);assert.doesNotMatch(JSON.stringify(d),/PRIVATE|SECRET/);
  assert.match(interactionSummary(d),/10062（操作不明）1件/);
});
test('response summaries cover a rolling 15 minutes and at most 200 operations, including p95 and unmeasured outcomes',async()=>{
  const {stats,tick}=fixture();
  for(let n=1;n<=240;n++){
    const i={async reply(){tick(n);}};const finish=stats.observe(i,'admin');await i.reply();finish();
  }
  const d=stats.snapshot();assert.equal(d.count,200);assert.deepEqual(d.display,{count:200,median:141,p95:230});
  assert.equal(d.age,null);assert.equal(d.failed,0);
  tick(900000);assert.equal(stats.snapshot().count,0);assert.match(interactionSummary(stats.snapshot()),/まだ操作の記録/);
});
test('diagnostics accept only finite timing aggregates, reuse the snapshot and show provisional guidance without identifying anyone',async()=>{
  let calls=0;
  const record={count:1,median:1560,p95:1560,user:'PRIVATE_USER'};
  const timing={count:2,failed:1,expired:1,duplicate:0,before:record,ack:null,
    groups:[{...record,feature:'voice'},{...record,feature:'PRIVATE_NAME'}],text:'PRIVATE_TEXT',feature:'SECRET'};
  const diagnose=createDiagnostics({version:'8.0.0',settings:{get:()=>({lobbyId:null,targetIds:[],voice:false})},pendingCount:()=>0,
    guild:{channels:{fetch:async()=>new Map()},members:{fetchMe:async()=>({})}},components:async()=>({}),capacity:async()=>({}),
    interactionTiming:()=>{calls++;return timing;},
  });
  const diagnostics=await diagnose(),s={id:'abc',view:'diagnostics',page:0,diagnostics};
  const summary=diagnosticsScreen(s),report=diagnosticsScreen({...s,diagnosticTab:'response'});
  assert.equal(calls,1);assert.match(JSON.stringify(summary),/応答エラー 1件/);assert.match(JSON.stringify(report),/受付前の処理/);
  assert.doesNotMatch(JSON.stringify([diagnostics,report]),/PRIVATE|SECRET/);
  for(const invalid of [{count:201},{expired:3},{failed:-1},{failed:NaN},{duplicate:1}])assert.equal(safeInteractionTiming({...timing,...invalid}),null);
  assert.equal(safeInteractionTiming({...timing,ack:{...record,p95:Infinity}}).ack,null);
});
test('home status includes only bounded local state and provides no private item, member or destination details',()=>{
  const raw={entryPending:true,entryAhead:3,gameActive:true,readingEnabled:true,readingOwned:true,readingWaiting:5,
    owner:'PRIVATE_OWNER',text:'PRIVATE_TEXT',version:'8.0.0',entries:3,voiceStopped:true,restart:true};
  const menu=mainMenuScreen({capabilities:raw}),admin=adminScreen({view:'home',id:'test'},{lobbyId:null,targetIds:[]},undefined,'',{status:raw});
  assert.match(JSON.stringify(menu),/前に3人/);assert.match(JSON.stringify(menu),/ゲームの続き/);assert.match(JSON.stringify(menu),/待ち 5\/8/);
  assert.match(JSON.stringify(admin),/v8\.0\.0/);assert.match(JSON.stringify(admin),/反映待ち/);assert.match(JSON.stringify(admin),/停止/);
  assert.doesNotMatch(JSON.stringify([menu,admin]),/PRIVATE/);
  const wrong={...raw,version:'PRIVATE_VERSION',entries:'PRIVATE_COUNT',readingOwned:false,entryPending:false,entryAhead:200};
  assert.doesNotMatch(JSON.stringify([mainMenuScreen({capabilities:wrong}),adminScreen({view:'home',id:'test'},{lobbyId:null,targetIds:[]},undefined,'',{status:wrong})]),/PRIVATE|待ち 5\/8|前に200人/);
});
