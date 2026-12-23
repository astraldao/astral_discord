import test from 'node:test';
import assert from 'node:assert/strict';
import {MessageFlags,PermissionFlagsBits as P} from 'discord.js';
import {commands} from '../src/commands.js';
import {commandChoices,commandAction,suggestCommand} from '../src/command-search.js';
import {createMainMenu} from '../src/main-menu.js';
import {createAdminController} from '../src/admin.js';

test('the two optional search fields return finite, fully reachable choices while typing in Japanese',()=>{
  for(const c of commands().map(c=>c.toJSON())){
    const [field]=c.options;
    assert.equal(field.name,'操作');assert.equal(field.autocomplete,true);assert.equal(field.choices,undefined);
    assert.equal(field.required,false);assert.equal(field.max_length,100);
    const list=commandChoices(c.name);
    assert.equal(new Set(list.map(r=>r.value)).size,list.length);assert.ok(list.length<=25);
    for(const {name,value} of list){
      assert.ok(name.length<=100&&value.length<=100&&commandAction(c.name,value));
      assert.ok(commandChoices(c.name,name).some(r=>r.value===value),name);
    }
  }
  const examples={menu:{'しなりお':'scenario','CoC':'scenario','ｶﾚﾝﾀﾞｰ':'calendar','よみあげ':'read','ずんだモン':'read','読み上げ 停止':'stop','ｖｃ':'vc','サイゼ':'dice','１Ｄ１００':'dice','しーと':undefined,'チップ':'wallet','絵文字':'workshop','呼び名':'profile','あそぶ':'game'},
    admin:{'検索 予算':'open-scenarios','環境変数':'open-runtime','スレッド 同期':'open-servers','サーバーコピー':'open-servers','更新':'open-updates','ｼﾝﾀﾞﾝ':'diagnose','じぇぶ':'diagnose','Ｊｅｖ':'diagnose','ぜいじゃくせい':'open-security','にってい':'open-densuke','いあきゃら':'open-trpg','共有投稿':'open-schedule','再起動':'open-restart','記録なし':undefined}};
  for(const [command,queries] of Object.entries(examples))for(const [query,top] of Object.entries(queries))assert.equal(commandChoices(command,query)[0]?.value,top,query);
  for(const key of ['constructor','__proto__','save','install-panel','unknown','stop:abc'])assert.ok(!commandAction('admin',key));
  assert.deepEqual(commandChoices('__proto__'),[]);assert.deepEqual(commandChoices('menu','a'.repeat(101)),[]);
  assert.deepEqual(commandChoices('menu',null),[]);assert.deepEqual(commandChoices('menu','💬'),[]);
});

test('autocomplete uses no runtime data or generic interaction reply, gates admin and never retries a failed response',async()=>{
  for(const [commandName,enabled,query,expected] of [['admin',true,'同期','open-servers'],['admin',false,'同期'],['menu',false,'ずんだもん','read'],['menu',false,'PRIVATE_QUERY'],['unknown',true,'画像']]){
    const results=[];
    await suggestCommand({commandName,memberPermissions:{has:permission=>permission===P.Administrator&&enabled},
      options:{getFocused:full=>{assert.equal(full,true);return {name:'操作',value:query};}},
      async respond(result){results.push(result);throw Error('network');},
    });
    assert.equal(results.length,1);assert.equal(results[0][0]?.value,expected);
    assert.doesNotMatch(JSON.stringify(results),/PRIVATE_QUERY/);
  }
});

function event(input){
  return {user:{id:'user'},channelId:'here',isChatInputCommand:()=>true,options:{getString:()=>input},
    async deferReply({flags}){assert.equal(flags,MessageFlags.Ephemeral);this.deferred=true;},
    async editReply(result){this.result=result;}};
}
test('unselected keywords show a private filtered picker without echoing free text, starting speech, running diagnostics or mutating state',async()=>{
  const called=[],onCall=()=>called.push(true);
  const menu=createMainMenu({access:async()=>({}),openCalendar:onCall,openRead:onCall,openGame:onCall});
  const admin=createAdminController({access:async()=>true,guild:{},settings:{get:()=>({lobbyId:null,targetIds:[]}),update:onCall},openRestart:onCall,openServers:onCall,diagnose:onCall});
  for(const [controller,term,match] of [[menu,'ずんだもん','read'],[menu,'カレンダー','calendar'],[admin,'同期','open-servers'],[admin,'Jev','diagnose'],[admin,'再起動','open-restart'],[menu,'読み上げを停止'],[menu,'PRIVATE_INPUT'],[admin,'PRIVATE_INPUT'],[admin,'save'],[menu,'help-topic']]){
    const i=event(term);await controller.handle(i);
    assert.deepEqual(called,[]);assert.doesNotMatch(JSON.stringify(i.result),/PRIVATE_INPUT/);
    const picker=i.result.components.flatMap(c=>c.toJSON().components).find(c=>c.type===3);
    if(match)assert.equal(picker.options[0].value,match);
    assert.ok(!picker.options.some(o=>o.value==='stop'||o.value==='save'));
  }
  const dice=event('dice');await menu.handle(dice);assert.match(dice.result.embeds[0].toJSON().title,/チャットダイス/);assert.deepEqual(called,[]);
});

test('untrusted admin provider errors never reach the user even for a picked destination',async()=>{
  for(const source of ['access','runtime']){
    const failure=async()=>{throw Error('PRIVATE_NATIVE_FAILURE');};
    const c=createAdminController({access:source==='access'?failure:async()=>true,guild:{},settings:{},openRuntime:failure});
    const i=event('open-runtime');await c.handle(i);
    assert.doesNotMatch(JSON.stringify(i.result),/PRIVATE_NATIVE/);assert.match(JSON.stringify(i.result),/現在の設定と権限/);
  }
});
