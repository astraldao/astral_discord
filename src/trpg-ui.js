import {actionPicker,selectedAction} from './compact-controls.js';
import {ActionRowBuilder,ButtonBuilder,ButtonStyle,StringSelectMenuBuilder,ChannelSelectMenuBuilder,ChannelType,ModalBuilder,TextInputBuilder,TextInputStyle,MessageFlags,AttachmentBuilder,escapeMarkdown,PermissionFlagsBits as P} from 'discord.js';
import {createHash,randomUUID} from 'node:crypto';
import {AdminSessions} from './admin.js';
import {canConfigure} from './commands.js';
import {themed,text,adminHomeButton,adminSectionButton,adminFeatureButton,menuHomeButton,acknowledgePrivate} from './ui.js';
import {visibleCharacters,searchScenarios,iacharaUrl,characterRevision} from './trpg-store.js';
import {createTrpgRepair,trpgPanelTarget} from './trpg-repair.js';
import {tableScreen,tableActions,tableActionKey} from './tables-ui.js';
import {backupScreen,createTrpgBackups} from './trpg-backup.js';
import {createIacharaClient} from './iachara.js';
const {payload}=themed('trpg');
const row=(...x)=>new ActionRowBuilder().addComponents(...x);
const button=(s,a,label,style=ButtonStyle.Secondary)=>new ButtonBuilder().setCustomId(`trpg:${s.id}:${a}`).setLabel(label).setStyle(style);
const link=(label,url)=>new ButtonBuilder().setLabel(label).setStyle(ButtonStyle.Link).setURL(url);
const menu=(s,a,label,items)=>new StringSelectMenuBuilder().setCustomId(`trpg:${s.id}:${a}`).setPlaceholder(label).addOptions(items);
const input=(id,label,max,required=true,value='')=>{
  const field=new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(TextInputStyle.Short).setMaxLength(max).setRequired(required).setPlaceholder({name:'例：星の神話、エンドロール',url:label.includes('共有URL')?'https://iachara.com/view/…':'https://ccfolia.com/rooms/…',query:'名前の一部でも検索できます',message:'https://discord.com/channels/… または メッセージID'}[id]??'入力してください');
  if(value)field.setValue(String(value).slice(0,max));
  return row(field);
};
export const trpgHomeActions=[{value:'scenarios',label:'ベース卓を探す',description:'シナリオ名で登録済みのURLを探す'},{value:'form-scenario',label:'ベース卓を登録',description:'シナリオ名とココフォリアのURLを登録'},{value:'archives',label:'PCの控えを確認',description:'パネルごとのPC・TXTを確認'},{value:'install',label:'キャラシパネルを設置',description:'共有・秘匿を選んで設置'},{value:'repairs',label:'キャラシパネルを復旧',description:'消えた投稿・結果未確認のパネルを確認'}];
export const characterActionKey=s=>createHash('sha256').update(JSON.stringify([s.panelId,s.ownOnly??false,s.pcQuery??'',s.page??0,s.entry])).digest('hex');
export function characterActions(s){return [{value:'characters',label:'一覧を更新',description:'保存済みのPC一覧を更新'},{value:'form-pc-search',label:'PC名で検索',description:'閲覧できるPCを名前で検索'},{value:'backup-panel',label:s.isAdmin?'このパネルの控えをZIPで保存':'自分の控えをZIPで保存',description:'現在閲覧を許可されたTXTだけを保存'},{value:'mine',label:s.ownOnly?'すべてのPCを表示':'自分のPCだけ表示',description:'PC一覧の表示範囲を切り替える'},...(s.ownOnly||s.pcQuery?[{value:'clear-pc-filter',label:'条件を解除',description:'名前・自分のPCの絞り込みを解除'}]:[])];}
function form(s,kind){
  if(kind==='repair-result'){s.repairToken=randomUUID().slice(0,12);return new ModalBuilder().setCustomId(`trpg:${s.id}:submit-repair-result:${s.repairToken}`).setTitle('パネルの投稿を登録').addComponents(input('message','Bot投稿のリンク、またはメッセージID',200,true,s.repairMessageDraft));}
  if(kind==='table-copy'){const source=s.copySource;s.copyModal={token:randomUUID().slice(0,12),id:source.id,revision:JSON.stringify(source)};return new ModalBuilder().setCustomId(`trpg:${s.id}:submit-table-copy:${s.copyModal.token}`).setTitle('卓セットを複製').addComponents(input('name','新しい卓名（伝助・参加PCは引き継がない）',100,true,s.copyName??`${source.name}（複製）`.slice(0,100)));}
  if(kind==='table' || kind==='table-edit'){const t=s.tableDraft??(kind==='table-edit'?s.tableForm:null);s.tableModal={token:randomUUID().slice(0,12),id:s.tableEditId??null,revision:s.tableForm?JSON.stringify(s.tableForm):undefined};return new ModalBuilder().setCustomId(`trpg:${s.id}:submit-table:${s.tableModal.token}`).setTitle(kind==='table'?'卓セットを作成':'卓セットを編集').addComponents(input('name','卓名',100,true,t?.name),input('answer','伝助の回答用URL（任意）',250,false,t?.answerUrl));}
  if(['table-search','table-scenario-search','table-pc-search'].includes(kind)){
    const view=kind==='table-search'?'tables':kind==='table-scenario-search'?'table-scenario':s.view;
    if(kind==='table-pc-search' && !['table-pcs','table-remove-pcs'].includes(view))throw new Error('参加PCの選択画面から検索してください。');
    const key=kind==='table-search'?'tableQuery':kind==='table-scenario-search'?'tableScenarioQuery':view==='table-pcs'?'tableAddQuery':'tableRemoveQuery';
    s.tableSearch={token:randomUUID().slice(0,12),kind,view,key,tableId:s.tableId};
    return new ModalBuilder().setCustomId(`trpg:${s.id}:submit-${kind}:${s.tableSearch.token}`).setTitle(kind==='table-search'?'卓名で検索':kind==='table-scenario-search'?'シナリオ名で検索':'参加PCを名前で検索').addComponents(input('query','名前の一部（空欄で検索を解除）',100,false,s[key]));
  }
  if(kind==='scenario' || kind==='scenario-edit'){
    const current=kind==='scenario-edit'?s.scenario:null,draft=s.scenarioDraft??current;
    s.scenarioModal={token:randomUUID().slice(0,12),id:current?.id??null,revision:current?JSON.stringify(current):undefined};
    return new ModalBuilder().setCustomId(`trpg:${s.id}:submit-scenario:${s.scenarioModal.token}`).setTitle(current?'ベース卓を修正':'ベース卓を登録').addComponents(input('name',current?'シナリオ名':'シナリオ名（同名は上書き）',100,true,draft?.name),input('url','ココフォリアのベース卓URL',250,true,draft?.url));
  }
  const m=new ModalBuilder().setCustomId(`trpg:${s.id}:submit-${kind==='scenario-edit'?'scenario':kind}`).setTitle({scenario:'ベース卓を登録','scenario-edit':'ベース卓を修正',search:'シナリオ名で検索','pc-search':'PC名で検索',register:'いあきゃらの共有URLを登録'}[kind]);
  if(kind==='search' || kind==='pc-search')m.addComponents(input('query',kind==='search'?'検索するシナリオ名':'検索するPC名',100,false,kind==='search'?s.query:s.pcQuery));
  else m.addComponents(input('url','いあきゃらの共有URL',100,true,s.registrationUrl));
  return m;
}
export function trpgPanel(p){
  const shared=p.mode==='shared';
  const message=payload('✦  キャラシ',`いあきゃらの共有URLを登録すると、PC名・URL・TXTの控えを保存できます。\n\n**${shared?'共有':'秘匿'}モード**\n${shared?'PC名と共有URLはメンバーが閲覧できます。':'PC名と共有URLは登録した本人と管理者だけが閲覧できます。'}\nTXTの控えは、どちらのモードでも本人と管理者だけに表示します。`,{components:[row(new ButtonBuilder().setCustomId(`trpg:p:${p.id}:open`).setLabel('PC一覧を開く').setStyle(ButtonStyle.Primary),new ButtonBuilder().setCustomId(`trpg:p:${p.id}:register`).setLabel('共有URLを登録').setStyle(ButtonStyle.Secondary))]});
  return message;
}
export function createTrpgController({store,guild,active=()=>true,iachara=createIacharaClient(),access=async i=>{const member=await guild.members.fetch({user:i.user.id,force:true});const channel=await guild.channels.fetch(i.channelId,{force:true});if(!channel?.permissionsFor(member)?.has(P.ViewChannel))throw new Error('このチャンネルの閲覧権限がありません。');return canConfigure(member.permissions);}}) {
  const sessions=new AdminSessions();const cooldown=new Map();
  const isAdmin=i=>access(i);const repair=createTrpgRepair({store,guild,render:trpgPanel});
  const managementSession=s=>s.entry==='admin' && s.isAdmin;
  const requireAdmin=s=>{if(!managementSession(s))throw new Error('管理者専用の操作です。/admin から開いてください。');};
  const backups=createTrpgBackups({store,authorize:authorizeSave});
  function screen(s,note=''){
    if(s.view==='backup'){if(!s.backup || s.backup.admin&&!s.isAdmin)throw new Error('控えの取得に必要な権限を確認できません。画面を開き直してください。');return backupScreen(s);}
    if(['home','install','scenarios','archives','tables','table','table-scenario','table-pcs','table-remove-pcs','delete-table','repairs','repair','repair-clear'].includes(s.view) && !managementSession(s))throw new Error('管理者専用の画面です。');
    const d=store.metadata();let title='✦  卓・キャラシ',body='',components=[],fields=[];
    const back=()=>row(button(s,'home','卓・キャラシのメニューへ'));
    const pagination=(page,pages)=>pages>1?[button(s,'prev','前のページ').setDisabled(page===0),button(s,'next','次のページ').setDisabled(page>=pages-1)]:[];
    if(s.view==='home'){
      body='**卓の準備・参加PCの管理**\n卓セットからシナリオ・伝助・参加PCをまとめて確認できます。内容は管理者だけに表示します。';
      fields=[{name:'卓セット',value:`進行中 ${d.tables.filter(t=>!t.completed).length}件 · 完了 ${d.tables.filter(t=>t.completed).length}件`,inline:true},{name:'ベース卓',value:`登録 ${d.scenarios.length}件`,inline:true},{name:'キャラシ',value:`パネル ${d.panels.length}件 · PC ${d.characters.length}件`}];
      components=[row(button(s,'tables','卓セット',ButtonStyle.Primary)),actionPicker(`trpg:${s.id}:home-actions`,trpgHomeActions,'ベース卓・キャラシの操作を選ぶ'),row(adminSectionButton('schedule'),adminHomeButton())];
    } else if(s.view==='install'){
      title='✦  キャラシパネルを設置';s.installToken??=randomUUID().slice(0,12);
      body=`**公開範囲** ${s.mode==='shared'?'共有':'秘匿'}\n**設置先** ${s.channelId?`<#${s.channelId}>`:'チャンネルを選んでください'}\n\n**秘匿** · PC名・URLは本人と管理者だけ\n**共有** · PC名・URLをメンバーに表示\nTXTはどちらも本人と管理者だけに表示します。\n既存パネルの公開範囲は変更しません。`;
      components=[row(menu(s,'mode','PC名・URLの公開範囲',[{label:'秘匿 · 本人と管理者だけ',value:'secret',default:s.mode!=='shared'},{label:'共有 · メンバーに表示',value:'shared',default:s.mode==='shared'}])),row(new ChannelSelectMenuBuilder().setCustomId(`trpg:${s.id}:channel`).setPlaceholder('パネルを設置するチャンネル').addChannelTypes(ChannelType.GuildText)),row(button(s,`place:${s.installToken}`,'この内容で設置',ButtonStyle.Primary).setDisabled(!s.channelId)),back()];
    } else if(s.view==='scenarios'){
      title='✦  ベース卓';if(s.scenario)s.scenario=d.scenarios.find(x=>x.id===s.scenario.id)??null;const items=searchScenarios(d.scenarios,s.query??'');const pages=Math.max(1,Math.ceil(items.length/20));s.page=Math.max(0,Math.min(s.page,pages-1));
      body=`${items.length}件 · ${s.page+1}/${pages}ページ${s.query?`\n検索：**${text(s.query)}**`:''}\n\n${s.scenario?`**${text(s.scenario.name)}**\n${s.scenario.url}`:items.length?'シナリオを選ぶと、ベース卓のURLが表示されます。':s.query?'該当するシナリオがありません。検索を解除するか、別の名前で検索してください。':'ベース卓は未登録です。「ベース卓を登録」から追加できます。'}`;
      const part=items.slice(s.page*20,s.page*20+20);
      if(part.length)components.push(row(menu(s,'scenario','ベース卓を選ぶ',part.map(x=>({label:x.name,value:x.id,default:x.id===s.scenario?.id})))));
      if(s.scenario)components.push(row(link('ココフォリアで開く',s.scenario.url)));
      components.push(row(button(s,'form-search','名前で検索'),...(s.query?[button(s,'clear-search','検索を解除')]:[]),button(s,s.scenario?'form-scenario-edit':'form-scenario',s.scenario?'選択した卓を修正':'ベース卓を登録')));
      if(pages>1)components.push(row(...pagination(s.page,pages)));
      components.push(back());
    } else if(s.view==='archives'){
      title='✦  PCの控え';body=d.panels.length?'確認するキャラシパネルを選んでください。管理者は登録されたPCとTXTの控えを閲覧できます。':'キャラシパネルは未設置です。「キャラシパネルを設置」から作成してください。';
      const pages=Math.max(1,Math.ceil(d.panels.length/25));s.page=Math.max(0,Math.min(s.page,pages-1));
      if(d.panels.length)components.push(row(menu(s,'archive-panel','控えを確認するパネル',d.panels.slice(s.page*25,s.page*25+25).map(p=>({label:`${p.mode==='secret'?'秘匿':'共有'} · ${guild.channels.cache.get(p.channelId)?.name??p.channelId}`.slice(0,100),value:p.id,description:`登録PC ${d.characters.filter(c=>c.panelId===p.id).length}件${p.repairPending?' · 復旧結果の確認が必要':''}`})))));
      if(pages>1){body+=`\n\n${s.page+1}/${pages}ページ`;components.push(row(...pagination(s.page,pages)));}
      components.push(row(button(s,'backup-all','全PCの控えをZIPで保存'),button(s,'install','キャラシパネルを設置')),back());
    } else if(s.view==='repairs'){
      title='✦  キャラシパネルの復旧';const pages=Math.max(1,Math.ceil(d.panels.length/25));s.page=Math.max(0,Math.min(s.page,pages-1));body=`${d.panels.length}件 · ${s.page+1}/${pages}ページ\n\n登録済みPCと公開範囲を保持して、パネルの入口を復旧します。`;
      if(d.panels.length)components.push(row(menu(s,'repair-select','復旧するパネルを選ぶ',d.panels.slice(s.page*25,s.page*25+25).map(p=>({label:`${p.mode==='secret'?'秘匿':'共有'} · ${guild.channels.cache.get(p.channelId)?.name??p.channelId}`.slice(0,100),value:p.id,description:`登録PC ${d.characters.filter(c=>c.panelId===p.id).length}件${p.repairPending?' · 復旧結果の確認が必要':''}`})))));else body+='\n\n復旧対象のパネルはありません。';
      if(pages>1)components.push(row(...pagination(s.page,pages)));components.push(back());
    } else if(s.view==='repair-clear'){
      title='✧  未送信として解除';body='設置先にBotのパネルがないことを確認しましたか？パネルがある場合は「復旧結果を登録」を使ってください。解除だけでは再投稿しません。';components=[row(button(s,'confirm-repair-clear','パネルがないことを確認・解除',ButtonStyle.Danger),button(s,'repair-back','解除せず戻る'))];
    } else if(s.view==='repair'){
      const p=d.panels.find(x=>x.id===s.repairId);if(!p)throw new Error('パネルが見つかりません。');title='✦  復旧内容を確認';
      body=`**公開範囲** ${p.mode==='secret'?'秘匿':'共有'}（変更しません）\n**登録PC** ${d.characters.filter(c=>c.panelId===p.id).length}件（保持します）\n**設置先** <#${p.repairPending?.channelId??s.repairChannelId}>\n\n`;
      if(p.repairPending){body+='前回の投稿結果が未確認です。設置先でBotのパネルを探し、メッセージの「リンクをコピー」で取得したリンクを登録してください。メッセージIDも使えます。結果を登録するまで再送しません。';components.push(row(button(s,'form-repair-result','復旧結果を登録',ButtonStyle.Primary),button(s,'repair-clear','設置先にパネルがない')));}
      else{body+='元のパネルが残っている場合は同じメッセージを更新します。失われた場合だけ再設置します。';components.push(row(new ChannelSelectMenuBuilder().setCustomId(`trpg:${s.id}:repair-channel`).setPlaceholder('復旧先のチャンネル').addChannelTypes(ChannelType.GuildText)),row(button(s,'confirm-repair','この内容で復旧',ButtonStyle.Primary)));}
      components.push(row(button(s,'repairs','復旧対象の一覧へ')));
    } else if(['tables','table','table-scenario','table-pcs','table-remove-pcs','delete-table'].includes(s.view)){
      const result=tableScreen(s,d);title=result.title;body=result.body;components=result.components;fields=result.fields??[];
    } else {
      if(s.tableReturn)requireAdmin(s);const p=d.panels.find(x=>x.id===s.panelId);if(!p)throw new Error('パネルが見つかりません。');
      title='✦  PC一覧';
      if(s.view==='duplicate'){
        const c=store.character(s.duplicate?.id,s.userId,s.panelId,false);title='✦  このPCは登録済みです';body=`**${text(c.name)}**\n${c.url}\n\n保存済みの控えを開くか、いあきゃらから最新データを取得するか選んでください。`;components=[row(button(s,'duplicate-open','保存済みPCを開く',ButtonStyle.Primary),button(s,'duplicate-update','最新データを取得')),row(button(s,'characters','PC一覧へ'))];
      }else if(s.view==='detail' || s.view==='preview' || s.view==='delete-character'){
        const c=store.character(s.characterId,s.userId,s.panelId,s.isAdmin);
        title=s.view==='preview'?'✦  TXTの控え':'✦  PCの控え';
        body=`**${text(c.name)}**\n${c.url}\n\n保存日時 <t:${Math.floor(c.updatedAt/1000)}:f>`;
        if(s.view==='delete-character'){
          title='✧  PC登録を解除';body=`**${text(c.name)}**\n${c.url}\n\nBotの登録とTXTの控えを削除し、卓セットの参加PCから外します。いあきゃらの元データは削除しません。\n必要なら、先にTXTをダウンロードしてください。`;components=[row(button(s,'download','TXTをダウンロード')),row(button(s,'confirm-delete-character','登録解除を確定',ButtonStyle.Danger),button(s,'detail','解除せず戻る'))];
        }else if(s.view==='preview'){
          const pages=Math.max(1,Math.ceil(c.txt.length/1400));s.page=Math.max(0,Math.min(s.page,pages-1));
          body+=`\n\n**TXT · ${s.page+1}/${pages}ページ**\n${escapeMarkdown(c.txt.slice(s.page*1400,(s.page+1)*1400)).replace(/@/g,'＠')}`;
          if(pages>1)components.push(row(...pagination(s.page,pages)));
          components.push(row(button(s,'download','TXTをダウンロード',ButtonStyle.Primary)),row(button(s,'detail','PCの控えへ'),button(s,s.tableReturn?'table-return':'characters',s.tableReturn?'参加PC一覧へ':'PC一覧へ')));
        }else{
          components.push(row(link('いあきゃらで開く',c.url)),row(button(s,'preview','TXTを読む',ButtonStyle.Primary),button(s,'download','TXTをダウンロード')),row(button(s,'refresh','URLから控えを更新'),button(s,'delete-character','登録を解除',ButtonStyle.Danger)),row(button(s,s.tableReturn?'table-return':'characters',s.tableReturn?'参加PC一覧へ':'PC一覧へ')));
        }
      }else{
        let items=visibleCharacters(d,s.panelId,s.userId,s.isAdmin);
        if(s.ownOnly)items=items.filter(c=>d.characters.some(x=>x.id===c.id && x.ownerId===s.userId));
        items=searchScenarios(items,s.pcQuery??'');
        const pages=Math.max(1,Math.ceil(items.length/10));s.page=Math.max(0,Math.min(s.page,pages-1));s.characterPage=s.page;
        const part=items.slice(s.page*10,s.page*10+10);
        const filtered=s.ownOnly || s.pcQuery;
        body=`${p.mode==='secret'?'秘匿':'共有'}モード · ${s.ownOnly?'自分のPC':'閲覧できるPC'} ${items.length}件 · ${s.page+1}/${pages}ページ${s.pcQuery?`\n検索：**${text(s.pcQuery)}**`:''}\n\n${part.map(c=>`**${text(c.name)}**\n${c.url}`).join('\n\n')||(filtered?'条件に合うPCがありません。条件を解除するか、新しい共有URLを登録してください。':'キャラシは未登録です。「共有URLを登録」から追加できます。')}\n\nTXTは本人と管理者だけが閲覧できます。`;
        const own=part.filter(c=>d.characters.some(x=>x.id===c.id && (x.ownerId===s.userId || s.isAdmin)));
        if(own.length)components.push(row(menu(s,'character','TXTの控えを確認するPC',own.map(c=>({label:c.name,value:c.id,description:c.url})))));
        components.push(actionPicker(`trpg:${s.id}:character-actions:${characterActionKey(s)}`,characterActions(s),'検索・表示・控えの操作を選ぶ'));
        components.push(row(button(s,'form-register','共有URLを登録',ButtonStyle.Primary),...pagination(s.page,pages)));
        components.push(managementSession(s)?row(button(s,'archives','パネル一覧へ')):row(menuHomeButton()));
      }
    }
    const message=payload(title,(note?`${note}\n\n`:'')+body,{components});message.attachments=[];if(fields.length)message.embeds[0].addFields(...fields);
    return message;
  }
  async function authorizeSave(i,s,{admin=false,owner=s.userId,characterId}={}){
    const currentAdmin=await isAdmin(i);
    if(sessions.get(s.id,i.user.id)!==s || s.originChannelId && s.originChannelId!==i.channelId)throw new Error('元の有効な画面から操作してください。');
    s.isAdmin=currentAdmin;
    if(admin || s.entry==='admin')requireAdmin(s);
    if(owner!==s.userId && !currentAdmin)throw new Error('管理者権限が変更されたため更新を中止しました。');
    if(characterId)store.character(characterId,s.userId,s.panelId,currentAdmin);
  }
  async function fetchSave(s,url,owner=s.userId,i,expectedId){url=iacharaUrl(url);const time=Date.now();const wait=Math.ceil(((cooldown.get(s.userId)??0)-time)/1000);if(wait>0)throw new Error(`次の更新まであと${wait}秒です。保存済みのTXTは閲覧できます。`);if(cooldown.size>1000)for(const [id,end] of cooldown)if(end<=time)cooldown.delete(id);cooldown.set(s.userId,time+30000);await i.editReply({...payload('✦  キャラシを取得中','いあきゃらから最新のデータを取得しています。保存済みの控えは、取得に成功してから更新します。'),attachments:[]});const result=await iachara.fetchCharacter(url);sessions.get(s.id,s.userId);s.isAdmin=await isAdmin(i);sessions.get(s.id,s.userId);if(owner!==s.userId && !s.isAdmin)throw new Error('管理者権限が変更されたため更新を中止しました。');s.characterId=await store.saveCharacter(s.panelId,owner,url,result,expectedId,()=>authorizeSave(i,s,{owner}));s.view='detail';s.page=0;}
  return {sessions,async refreshPanels(){
    let updated=0,failed=0;
    for(const p of store.metadata().panels){
      if(!active())break;
      if(!p.messageId)continue;
      try{const channel=await guild.channels.fetch(p.channelId);const message=await channel.messages.fetch(p.messageId);if(!active())break;await message.edit(trpgPanel(p));updated++;}
      catch{failed++;}
    }
    return {updated,failed};
  },async open(i){await acknowledgePrivate(i);if(!await isAdmin(i))throw new Error('管理者専用です。');const previous=sessions.resume(i.user.id,i.channelId,s=>managementSession(s));if(previous){
    const data=store.metadata();
    if(['table','table-scenario','table-pcs','table-remove-pcs','delete-table'].includes(previous.view)&&!data.tables.some(t=>t.id===previous.tableId)){previous.view='tables';delete previous.tableId;}
    if(previous.panelId&&!data.panels.some(p=>p.id===previous.panelId)){previous.view='archives';delete previous.panelId;}
    await i.editReply(screen(previous,'前の操作を再開しました。'));return;
  }const s=sessions.create(i.user.id);s.entry='admin';s.isAdmin=true;s.originChannelId=i.channelId;s.view='home';await i.editReply(screen(s));},async handle(i){let s,locked=false;
    try {
      const parts=i.customId.split(':');
      if(parts[1]==='p'){
        const p=store.metadata().panels.find(x=>x.id===parts[2]);const direct=parts[3]==='register';
        if(!p || p.channelId!==i.channelId || p.messageId!==i.message?.id || !['open','register'].includes(parts[3]))throw new Error('このパネルは利用できません。');
        if(!direct)await i.deferReply({flags:MessageFlags.Ephemeral});
        const admin=await isAdmin(i);s=sessions.create(i.user.id);
        Object.assign(s,{entry:'panel',isAdmin:admin,originChannelId:i.channelId,view:'characters',panelId:p.id});
        if(direct)await i.showModal(form(s,'register'));else await i.editReply(screen(s));
        return;
      }
      s=sessions.get(parts[1],i.user.id);if(s.originChannelId && s.originChannelId!==i.channelId)throw new Error('元のチャンネルから操作してください。');let action=parts[2];if(s.busy)throw new Error('前の操作を処理中です。');s.busy=true;locked=true;
      if(action==='home-actions'||action==='character-actions'){const home=action==='home-actions';if(home?!managementSession(s)||s.view!=='home':s.view!=='characters'||!s.panelId||parts[3]!==characterActionKey(s))throw new Error('現在の操作一覧から選び直してください。');action=selectedAction(i.values,home?trpgHomeActions:characterActions(s));if(!action)throw new Error('この画面の選択欄から選び直してください。');}
      if(action==='table-actions'){if(s.entry!=='admin'||s.view!=='table')throw new Error('管理用の卓セットから操作してください。');const t=store.table(s.tableId);if(parts[3]!==tableActionKey(t))throw new Error('卓セットが変わりました。開き直して確認してください。');action=selectedAction(i.values,tableActions(t));if(!action)throw new Error('この卓の操作一覧から選び直してください。');}
      if(action.startsWith('form-')){s.isAdmin=await isAdmin(i);sessions.get(s.id,s.userId);if(s.entry==='admin'||s.tableReturn)requireAdmin(s);const kind=action.slice(5);if(!['register','pc-search'].includes(kind))requireAdmin(s);if(['register','pc-search'].includes(kind) && !s.panelId)throw new Error('パネルから開いてください。');if(kind==='repair-result'){const p=store.metadata().panels.find(x=>x.id===s.repairId);if(!p?.repairPending)throw new Error('未確認の復旧処理はありません。');s.repairStage={id:p.id,channelId:p.repairPending.channelId,revision:JSON.stringify(p)};}if(kind==='scenario'){s.view='scenarios';if(s.scenarioDraftId)delete s.scenarioDraft;s.scenarioDraftId=null;}if(kind==='scenario-edit'){const id=s.scenario?.id;if(s.scenarioDraftId!==id)delete s.scenarioDraft;s.scenario=store.metadata().scenarios.find(x=>x.id===id);if(!s.scenario)throw new Error('ベース卓を選んでください。');s.scenarioDraftId=id;}if(kind==='table'){if(s.tableEditId)delete s.tableDraft;s.tableForm=null;s.tableEditId=null;}if(kind==='table-copy'){const source=store.table(s.tableId);if(s.copySource?.id!==source.id)delete s.copyName;s.copySource=source;}if(kind==='table-edit'){s.tableForm=store.table(s.tableId);s.tableEditId=s.tableId;}await i.showModal(form(s,kind));return;}
      // Always create a private response, including forged/public component requests.
      if(i.message?.flags?.has(MessageFlags.Ephemeral))await i.deferUpdate();else await i.deferReply({flags:MessageFlags.Ephemeral});s.isAdmin=await isAdmin(i);sessions.get(s.id,s.userId);if(s.entry==='admin'||s.tableReturn)requireAdmin(s);let note='';const checkAdmin=()=>authorizeSave(i,s,{admin:true});
      if(['home','scenarios','archives','install','tables','repairs'].includes(action)){requireAdmin(s);s.view=action;s.page=action==='tables'?(s.tableListPage??0):0;s.mode??='secret';if(action==='install')s.installToken=randomUUID().slice(0,12);delete s.deleteCharacter;delete s.deleteTable;delete s.tableReturn;}
      else if(action==='mode'){requireAdmin(s);if(!['secret','shared'].includes(i.values[0]))throw new Error('公開範囲を選択してください。');s.mode=i.values[0];}
      else if(action==='channel'){requireAdmin(s);s.channelId=i.values[0];}
      else if(action==='place'){
        requireAdmin(s);
        if(s.view!=='install' || !s.installToken || parts[3]!==s.installToken)throw new Error('最新の設置画面から内容を確認してください。');
        const channel=await trpgPanelTarget(guild,s.channelId);
        const id=await store.addPanel(channel.id,s.mode,checkAdmin),p=store.metadata().panels.find(x=>x.id===id);
        // Keep the panel identity before any send. Unknown outcomes use the same
        // durable reservation and adoption flow as repairing an existing panel.
        delete s.installToken;s.repairId=id;s.repairChannelId=channel.id;s.repairStage={id,revision:JSON.stringify(p)};s.view='repair';
        await repair.repair({...s.repairStage,channelId:channel.id},checkAdmin);
        s.repairStage=null;s.view='home';note='✓ キャラシパネルを設置しました。';
      }
      else if(action==='repair-select'){requireAdmin(s);const p=store.metadata().panels.find(x=>x.id===i.values[0]);if(!p)throw new Error('パネルを選び直してください。');s.repairId=p.id;s.repairChannelId=p.channelId;s.repairStage={id:p.id,revision:JSON.stringify(p)};s.view='repair';delete s.repairMessageDraft;}
      else if(action==='repair-channel'){requireAdmin(s);if(s.view!=='repair' || !s.repairStage)throw new Error('復旧対象を選んでください。');s.repairChannelId=i.values[0];}
      else if(action==='repair-clear'){requireAdmin(s);if(s.view!=='repair')throw new Error('復旧画面から操作してください。');const p=store.metadata().panels.find(x=>x.id===s.repairId);if(!p?.repairPending)throw new Error('未確認の復旧処理はありません。');s.repairStage={id:p.id,revision:JSON.stringify(p)};s.view='repair-clear';}
      else if(action==='repair-back'){requireAdmin(s);s.view='repair';}
      else if(action==='confirm-repair-clear'){requireAdmin(s);if(s.view!=='repair-clear')throw new Error('解除の確認画面から操作してください。');await repair.clearPending(s.repairStage,async()=>{sessions.get(s.id,s.userId);s.isAdmin=await isAdmin(i);sessions.get(s.id,s.userId);requireAdmin(s);});s.view='repairs';note='✓ 未確認の状態を解除しました。再設置する場合は対象を選び直してください。';}
      else if(action==='confirm-repair'){
        requireAdmin(s);if(s.view!=='repair' || !s.repairStage)throw new Error('復旧内容の確認から操作してください。');
        const result=await repair.repair({...s.repairStage,channelId:s.repairChannelId},async()=>{sessions.get(s.id,s.userId);s.isAdmin=await isAdmin(i);sessions.get(s.id,s.userId);requireAdmin(s);});
        s.repairStage=null;s.view='repairs';note=result==='updated'?'✓ 既存のパネルを更新しました。':'✓ PC登録と公開範囲を保持して再設置しました。';
      }
      else if(action==='submit-repair-result'){
        requireAdmin(s);if(s.view!=='repair' || !s.repairToken || parts[3]!==s.repairToken)throw new Error('最新の復旧結果フォームから操作してください。');const value=i.fields.getTextInputValue('message').trim();s.repairMessageDraft=value.slice(0,200);
        await repair.adopt(s.repairStage,value,async()=>{sessions.get(s.id,s.userId);s.isAdmin=await isAdmin(i);sessions.get(s.id,s.userId);requireAdmin(s);});delete s.repairToken;s.view='repairs';note='✓ 確認したパネルを復旧先として登録しました。';
      }
      else if(action==='submit-scenario'){
        requireAdmin(s);if(!s.scenarioModal || parts[3]!==s.scenarioModal.token)throw new Error('最新の入力フォームから操作してください。');
        const name=i.fields.getTextInputValue('name'),url=i.fields.getTextInputValue('url');s.scenarioDraft={name:String(name).slice(0,100),url:String(url).slice(0,250)};
        const id=s.scenarioModal.id?await store.editScenario(s.scenarioModal.id,name,url,s.scenarioModal.revision,checkAdmin):await store.scenario(name,url,checkAdmin);
        note=s.scenarioModal.id?'✓ ベース卓を修正しました。':'✓ ベース卓を登録しました。';s.scenario=store.metadata().scenarios.find(x=>x.id===id);s.view='scenarios';delete s.scenarioDraft;delete s.scenarioModal;
      }
      else if(action==='clear-search'){requireAdmin(s);s.query='';s.scenario=null;s.page=0;s.view='scenarios';}
      else if(action==='submit-search'){requireAdmin(s);s.query=i.fields.getTextInputValue('query');s.view='scenarios';s.page=0;s.scenario=null;}
      else if(action==='scenario'){requireAdmin(s);delete s.scenarioDraft;s.scenario=store.metadata().scenarios.find(x=>x.id===i.values[0]);if(!s.scenario)throw new Error('シナリオが見つかりません。');}
      else if(action==='archive-panel'){requireAdmin(s);delete s.tableReturn;s.panelId=i.values[0];s.view='characters';s.page=0;s.characterPage=0;s.pcQuery='';s.ownOnly=false;s.registrationUrl='';}
      else if(action==='submit-pc-search'){if(!s.panelId)throw new Error('パネルから開いてください。');s.pcQuery=i.fields.getTextInputValue('query').trim().slice(0,100);s.view='characters';s.page=0;}
      else if(action==='mine'){if(!s.panelId)throw new Error('パネルから開いてください。');s.ownOnly=!s.ownOnly;s.view='characters';s.page=0;}
      else if(action==='clear-pc-filter'){s.pcQuery='';s.ownOnly=false;s.view='characters';s.page=0;}
      else if(action==='submit-register'){s.registrationUrl=i.fields.getTextInputValue('url').trim().slice(0,100);const url=iacharaUrl(s.registrationUrl);const existing=store.metadata().characters.find(c=>c.panelId===s.panelId && c.ownerId===s.userId && c.url===url);if(existing){s.duplicate={id:existing.id,url};s.view='duplicate';s.page=0;}else{await fetchSave(s,url,s.userId,i);note='✓ PC名・共有URL・TXTを保存しました。';}}
      else if(['duplicate-open','duplicate-update'].includes(action)){if(s.view!=='duplicate' || !s.duplicate)throw new Error('登録済みPCの確認画面から操作してください。');const c=store.character(s.duplicate.id,s.userId,s.panelId,false);if(c.url!==s.duplicate.url)throw new Error('PCを選び直してください。');if(action==='duplicate-update'){await fetchSave(s,c.url,s.userId,i,c.id);note='✓ 最新のキャラデータを保存しました。';}else{s.characterId=c.id;s.view='detail';s.page=0;}delete s.duplicate;}
      else if(action==='table-filter'){requireAdmin(s);if(!['active','completed','all'].includes(i.values[0]))throw new Error('卓の表示条件を選び直してください。');s.tableFilter=i.values[0];s.tableQuery='';s.tableListPage=0;s.page=0;s.view='tables';}
      else if(['pin-table','unpin-table','complete-table','reopen-table'].includes(action)){requireAdmin(s);if(s.view!=='table' || !s.tableStateRevision)throw new Error('卓セットの詳細から操作してください。');const key=['pin-table','unpin-table'].includes(action)?'pinned':'completed',value=['pin-table','complete-table'].includes(action);await store.setTableState(s.tableId,key,value,s.tableStateRevision,checkAdmin);note=key==='pinned'?(value?'✓ 卓を固定しました。':'✓ 卓の固定を解除しました。'):(value?'✓ 完了にしました。PC・控え・URLは保持しています。':'✓ 進行中に戻しました。');}
      else if(action==='character'){delete s.tableReturn;store.character(i.values[0],s.userId,s.panelId,s.isAdmin);s.characterId=i.values[0];s.view='detail';s.page=0;}
      else if(action==='characters'){delete s.tableReturn;delete s.deleteCharacter;s.view='characters';s.page=s.characterPage??0;}
      else if(action==='refresh'){const c=store.character(s.characterId,s.userId,s.panelId,s.isAdmin);await fetchSave(s,c.url,c.ownerId,i,c.id);note='✓ 最新のキャラデータを保存しました。';}
      else if(action==='detail'){delete s.deleteCharacter;store.character(s.characterId,s.userId,s.panelId,s.isAdmin);s.view='detail';s.page=0;}
      else if(action==='preview'){store.character(s.characterId,s.userId,s.panelId,s.isAdmin);s.view='preview';s.page=0;}
      else if(action==='download'){const c=store.character(s.characterId,s.userId,s.panelId,s.isAdmin);await i.editReply({...screen(s),files:[new AttachmentBuilder(Buffer.from(c.txt,'utf8'),{name:`character-${c.id}.txt`})]});return;}
      else if(action==='submit-table-copy'){requireAdmin(s);if(!s.copyModal || parts[3]!==s.copyModal.token)throw new Error('最新の複製フォームから操作してください。');const name=i.fields.getTextInputValue('name');s.copyName=String(name).slice(0,100);s.tableId=await store.cloneTable(s.copyModal.id,name,s.copyModal.revision,checkAdmin);delete s.copyModal;delete s.copyName;delete s.copySource;s.tableScenarioQuery='';s.tableAddQuery='';s.tableRemoveQuery='';s.view='table';s.page=0;note='✓ 卓を複製しました。伝助URLと参加PCは空欄です。';}
      else if(action==='submit-table'){
        requireAdmin(s);if(!s.tableModal || parts[3]!==s.tableModal.token)throw new Error('最新の入力フォームから操作してください。');s.tableDraft={name:i.fields.getTextInputValue('name').slice(0,100),answerUrl:i.fields.getTextInputValue('answer').slice(0,250)};
        s.tableId=await store.saveTable(s.tableModal.id,s.tableDraft.name,s.tableDraft.answerUrl,s.tableModal.revision,checkAdmin);delete s.tableDraft;delete s.tableModal;s.tableEditId=null;s.view='table';s.page=0;note='✓ 卓セットを保存しました。';
      }
      else if(action==='table-select'){requireAdmin(s);store.table(i.values[0]);if(s.tableId!==i.values[0]){s.tableScenarioQuery='';s.tableAddQuery='';s.tableRemoveQuery='';delete s.copyName;delete s.copySource;delete s.copyModal;}s.tableId=i.values[0];delete s.tableDraft;s.view='table';s.page=0;}
      else if(['table','table-scenario','table-pcs','table-remove-pcs'].includes(action)){requireAdmin(s);store.table(s.tableId);delete s.deleteTable;s.view=action;s.page=0;}
      else if(['submit-table-search','submit-table-scenario-search','submit-table-pc-search'].includes(action)){
        requireAdmin(s);const f=s.tableSearch;if(!f || f.kind!==action.slice(7) || parts[3]!==f.token || (f.view!=='tables' && f.tableId!==s.tableId))throw new Error('最新の検索フォームから操作してください。');
        s[f.key]=i.fields.getTextInputValue('query').trim().slice(0,100);s.view=f.view;s.page=0;delete s.tableSearch;
      }
      else if(['clear-table-search','clear-table-scenario-search','clear-table-pc-search'].includes(action)){
        requireAdmin(s);const key=action==='clear-table-search'?'tableQuery':action==='clear-table-scenario-search'?'tableScenarioQuery':s.view==='table-pcs'?'tableAddQuery':s.view==='table-remove-pcs'?'tableRemoveQuery':null;
        if(!key)throw new Error('参加PCの一覧から検索を解除してください。');s[key]='';s.page=0;if(action==='clear-table-search')s.view='tables';
      }
      else if(action==='table-character'){
        requireAdmin(s);const t=store.table(s.tableId);if(!t.characterIds.includes(i.values[0]))throw new Error('この卓の参加PCを選んでください。');
        const pc=store.metadata().characters.find(x=>x.id===i.values[0]);if(!pc)throw new Error('PC登録が見つかりません。');
        s.tableReturn={tableId:s.tableId,page:s.page};s.panelId=pc.panelId;s.characterId=pc.id;s.view='detail';s.page=0;
      }
      else if(action==='table-return'){
        requireAdmin(s);if(!s.tableReturn)throw new Error('卓セットから開いてください。');store.table(s.tableReturn.tableId);s.tableId=s.tableReturn.tableId;s.view='table-remove-pcs';s.page=s.tableReturn.page;delete s.tableReturn;
      }
      else if(action==='table-set-scenario'){requireAdmin(s);await store.setTableScenario(s.tableId,i.values[0],checkAdmin);s.view='table';s.page=0;note='✓ シナリオを設定しました。';}
      else if(action==='table-add-characters' || action==='table-remove-characters'){requireAdmin(s);await store.changeTableCharacters(s.tableId,i.values,action==='table-remove-characters',checkAdmin);note=action==='table-add-characters'?'✓ 参加PCを追加しました。':'✓ 卓セットからPCを外しました。登録・控えは保持しています。';}
      else if(action==='delete-table'){requireAdmin(s);s.deleteTable=JSON.stringify(store.table(s.tableId));s.view='delete-table';}
      else if(action==='confirm-delete-table'){requireAdmin(s);if(s.view!=='delete-table' || !s.deleteTable)throw new Error('卓セットの削除確認から操作してください。');await store.removeTable(s.tableId,s.deleteTable,checkAdmin);delete s.deleteTable;s.view='tables';s.page=0;note='✓ 卓セットを削除しました。';}
      else if(action==='delete-character'){const c=store.character(s.characterId,s.userId,s.panelId,s.isAdmin);s.deleteCharacter={id:c.id,revision:characterRevision(c)};s.view='delete-character';}
      else if(action==='confirm-delete-character'){
        if(s.view!=='delete-character' || !s.deleteCharacter || s.deleteCharacter.id!==s.characterId)throw new Error('登録解除の確認画面から操作してください。');
        await store.removeCharacter(s.characterId,s.userId,s.panelId,s.isAdmin,s.deleteCharacter.revision,()=>authorizeSave(i,s,{characterId:s.characterId}));delete s.deleteCharacter;s.characterId=null;s.view='characters';s.page=s.characterPage??0;if(s.tableReturn){s.tableId=s.tableReturn.tableId;s.view='table-remove-pcs';s.page=s.tableReturn.page;delete s.tableReturn;}note='✓ PC登録と控えを削除しました。';
      }
      else if(action==='backup-panel' || action==='backup-all'){await backups.start(i,s,action==='backup-all');return;}
      else if(action==='backup-part'){await backups.download(i,s,parts[3],parts[4]);return;}
      else if(action==='backup-return')backups.back(s,parts[3]);
      else if(action==='prev' || action==='next')s.page+=action==='prev'?-1:1;
      else throw new Error('不明な操作です。');
      await authorizeSave(i,s);await i.editReply(screen(s,note));
    }catch(e){
      const components=[];
      // Recovery buttons carry no stored data. Every click still rechecks access.
      if(s && locked){
        if(s.view==='backup' && s.backup)components.push(row(button(s,`backup-return:${s.backup.token}`,'一覧へ戻る'),button(s,`backup-part:${s.backup.token}:${s.backup.page}`,'このZIPを再取得'),button(s,s.backup.scope===null?'backup-all':'backup-panel','最新の控えを取得')));
        else if(s.entry==='admin' && ['repairs','repair','repair-clear'].includes(s.view))components.push(row(button(s,'repairs','復旧対象の一覧へ'),...(s.view==='repair' && store.metadata().panels.find(p=>p.id===s.repairId)?.repairPending?[button(s,'form-repair-result','復旧結果を登録')]:[])));
        else if(s.entry==='admin' && s.view==='scenarios')components.push(row(button(s,'scenarios','ベース卓一覧へ'),...(s.scenarioDraft?[button(s,s.scenarioDraftId?'form-scenario-edit':'form-scenario','入力を修正')]:[])));
        else if(s.entry==='admin' && ['tables','table','table-scenario','table-pcs','table-remove-pcs','delete-table'].includes(s.view))components.push(row(button(s,'tables','卓セット一覧へ'),...(s.copyName!==undefined?[button(s,'form-table-copy','複製名を修正')]:s.tableDraft?[button(s,s.tableEditId?'form-table-edit':'form-table','入力を修正')]:(s.tableId?[button(s,'table','卓セットへ')]:[]))));
        else if(s.panelId)components.push(row(button(s,s.tableReturn?'table-return':'characters',s.tableReturn?'参加PC一覧へ':'PC一覧へ'),button(s,'form-register','共有URLを入力し直す')));
        else if(s.entry==='admin')components.push(row(button(s,'home','卓・キャラシのメニューへ')));
      }
      components.push(row(adminFeatureButton('open-trpg'),adminSectionButton('schedule'),menuHomeButton()));
      const error=payload('✧  卓・キャラシ',`操作できませんでした：${text(e.message)}\n既存の控えは保持しています。`,{state:'error',components});error.attachments=[];if(i.deferred || i.replied)await i.editReply(error);else await i.reply({...error,flags:MessageFlags.Ephemeral});}finally{if(locked)s.busy=false;}
  }};
}
