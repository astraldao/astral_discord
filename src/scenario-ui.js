import {createScenarioThreads} from './scenario-threads.js';
import {randomBytes} from 'node:crypto';
import {ActionRowBuilder,ChannelType,MessageFlags,ModalBuilder,PermissionFlagsBits as P,TextInputBuilder,TextInputStyle} from 'discord.js';
import {acknowledgePrivate} from './ui.js';
import {invalidScenario,scenarioId} from './scenario-record.js';
import {currentRows,errorScreen,progressScreen,scenarioUsage,searchScreen} from './scenario-cards.js';

const ttl=20*60000,key=()=>randomBytes(12).toString('hex');
const ensure=ok=>{if(!ok)throw invalidScenario();};
const forms={new:'どんな作品を探しますか？',local:'DBだけで探す',more:'追加・変更したい条件は？'};
const modal=(form,id)=>new ModalBuilder().setCustomId(`scenario:${id}:submit`).setTitle(forms[form])
  .addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('conditions')
    .setLabel(form==='more'?'前の検索に足す条件':'人数、時間、ジャンルなど').setStyle(TextInputStyle.Short)
    .setPlaceholder(form==='more'?'やっぱり2人。無料で秘匿HOあり':'3人で遊べるシティ、8時間以内。作品名は「 」で')
    .setMinLength(1).setMaxLength(240).setRequired(true)));
async function canRead(guild,ctx){
  const [member,channel]=await Promise.all([
    guild.members.fetch({user:ctx.user,force:true}),guild.channels.fetch(ctx.channel,{force:true}),
  ]);
  if(member?.id!==ctx.user||member.user?.bot||member.pending||channel?.id!==ctx.channel||channel.guildId!==ctx.guild||
    !channel.isTextBased?.()||!channel.permissionsFor(member)?.has(P.ViewChannel)||!channel.permissionsFor(member)?.has(P.UseApplicationCommands))return false;
  if(channel.type===ChannelType.PrivateThread&&!channel.permissionsFor(member).has(P.ManageThreads)){
    return (await channel.members.fetch({member:ctx.user,force:true}))?.id===ctx.user;
  }
  return true;
}
function allowed(s,action){
  if(action==='home')return true;
  if(s.tab==='home')return ['new','local','saved','talk','talklocal'].includes(action)||!!s.result&&['more','resume'].includes(action);
  const rows=currentRows(s);
  if(action==='retry')return s.tab==='results'&&s.view==='summary'&&!s.result.local&&s.result.retryAt!=null;
  if(!rows.length)return s.tab==='results'&&['more','local','saved'].includes(action);
  if(s.view==='detail')return ['list','save','remove'].includes(action);
  if(s.view==='pick')return ['list','compare'].includes(action);
  if(s.view==='compare')return action==='list';
  return ['save','remove','jump','similar','detail','go'].includes(action)||action==='more'&&s.tab==='results'||action==='page'&&rows.length>25;
}
export function createScenarioController({guild,client,service,adminAccess,active=()=>true,now=Date.now}){
  const sessions=new Map(),threads=createScenarioThreads({guild,client,service,active,now});
  const context=i=>{
    ensure(service&&active()&&i.guildId===guild.id&&!i.user?.bot&&[i.guildId,i.user?.id,i.channelId].every(scenarioId));
    return {guild:guild.id,user:i.user.id,channel:i.channelId};
  };
  const sessionKey=ctx=>ctx.user+'/'+ctx.channel;
  const live=(ctx,s)=>active()&&sessions.get(sessionKey(ctx))===s&&s.expires>now();
  const access=async(ctx,s)=>live(ctx,s)&&await canRead(guild,ctx)&&live(ctx,s);
  const remove=id=>{clearTimeout(sessions.get(id)?.timer);sessions.delete(id);};
  function touch(ctx,s){
    const id=sessionKey(ctx);
    remove(id);
    s.expires=now()+ttl;
    s.timer=setTimeout(()=>{if(sessions.get(id)===s)remove(id);},ttl).unref();
    sessions.set(id,s);
    if(sessions.size>150)remove(sessions.keys().next().value);
  }
  async function show(i,ctx,s,notice){
    ensure(await access(ctx,s));
    s.saved=service.list(ctx);
    s.key=key();delete s.form;
    touch(ctx,s);
    await i.editReply(searchScreen(s,now(),notice));
  }
  async function open(i){
    await acknowledgePrivate(i);
    const ctx=context(i),id=sessionKey(ctx),old=sessions.get(id);
    ensure(!old?.busy);
    const s={online:service.online,tab:'home',index:0,view:'summary',result:old&&live(ctx,old)?old.result:null,busy:true};
    touch(ctx,s);
    try{await show(i,ctx,s);}finally{s.busy=false;}
  }
  async function admin(i){
    await acknowledgePrivate(i);
    const ctx=context(i);
    ensure(await adminAccess(i)===true&&active());
    await i.editReply(scenarioUsage(service.stats(ctx)));
  }
  async function act(i,ctx,s,name){
    const authorize=()=>access(ctx,s),rows=currentRows(s),record=rows[s.index];
    const member=i.isModalSubmit();
    if(member){
      ensure(name==='submit');
    }else{
      ensure(allowed(s,name));
      if(['jump','go','compare'].includes(name))ensure(i.isStringSelectMenu());
      else ensure(i.isButton());
      if(Object.hasOwn(forms,name)){
        // A blank modal has no saved data. Check fresh Discord access at
        // submission, before any lookup, external call or saved change.
        s.form={key:key(),name};
        await i.showModal(modal(name,s.form.key));
        return;
      }
    }
    await acknowledgePrivate(i);
    ensure(await authorize());
    let notice='';
    const mode=s.form?.name;
    delete s.form;
    if(name==='talk'||name==='talklocal'){
      notice=await threads.start(ctx,name==='talklocal',authorize);
    }else if(name==='retry'){
      if(!(s.result.retryAt>now())){
        await i.editReply(progressScreen());
        const result=await service.search(ctx,{retry:s.result},authorize);
        if(result.blocked)notice=result.note+'\n前の結果を表示しています。';
        else{s.result=result;s.index=0;}
      }
    }else if(member||name==='similar'){
      const value=member?i.fields.getTextInputValue('conditions'):undefined;
      const similar=name==='similar'?record:undefined;
      ensure(member?Object.hasOwn(forms,mode):!!similar);
      const previous=mode==='more'||similar&&s.tab==='results'?s.result.filters:{};
      const local=mode==='local'||(mode==='more'||!!similar)&&s.result?.local===true;
      await i.editReply(progressScreen());
      const result=await service.search(ctx,{value,similar,previous,local},authorize);
      if(result.blocked)notice=result.note+(s.tab==='results'?'\n前の結果を表示しています。':'');
      else{s.result=result;s.tab='results';s.index=0;s.view='summary';}
    }else if(name==='save'||name==='remove'){
      ensure(record);
      const enabled=name==='save';
      ensure(enabled!==s.saved.some(item=>item.sourceUrl===record.sourceUrl));
      const done=await service.save(ctx,record,enabled,authorize);
      notice=done?(enabled?'✓ 候補に保存しました。':'保存を解除しました。'):'保存は50作品までです。';
      if(s.tab==='saved'&&!enabled){s.index=Math.max(0,Math.min(s.index,rows.length-2));s.view='summary';}
    }else if(name==='jump'||name==='compare'){
      const first=Math.floor(s.index/25)*25;
      ensure(Array.isArray(i.values)&&i.values.length>=(name==='jump'?1:2)&&i.values.length<=(name==='jump'?1:3)&&new Set(i.values).size===i.values.length);
      ensure(i.values.every(n=>typeof n==='string'&&/^(0|[1-9]\d?)$/u.test(n)&&Number(n)>=first&&Number(n)<first+25&&rows[Number(n)]));
      if(name==='jump')s.index=Number(i.values[0]);
      else{s.view='compare';s.compare=i.values.map(Number);}
    }else if(name==='page')s.index=s.index>=25?0:25;
    else if(name==='list'||name==='detail')s.view=name==='list'?'summary':'detail';
    else{
      if(name==='go'){
        ensure(i.values?.length===1&&['pick','saved','home','resume'].includes(i.values[0]));
        name=i.values[0];
      }
      if(name==='pick'){
        ensure(rows.length-Math.floor(s.index/25)*25>1);s.view='pick';
      }else{
        ensure(['home','saved'].includes(name)||name==='resume'&&s.result);
        s.tab=name==='resume'?'results':name;s.index=0;s.view='summary';
      }
    }
    await show(i,ctx,s,notice);
  }
  async function handle(i){
    let locked;
    try{
      const ctx=context(i);
      if(i.customId?.startsWith('scenario:talk:')){
        try{await threads.handle(i);}catch{/* Never edit a shared thread reply after a failed button acknowledgement. */}
        return;
      }
      const s=sessions.get(sessionKey(ctx));
      const control=i.customId?.match(/^scenario:([0-9a-f]{24}):([a-z]{1,10})$/u);
      ensure(control&&s&&live(ctx,s)&&!s.busy);
      ensure(control[1]===(i.isModalSubmit()?s.form?.key:s.key));
      s.busy=true;locked=s;
      await act(i,ctx,s,control[2]);
    }catch{
      // Stale/foreign clicks receive a separate private message. They must
      // never replace an active search or disclose another viewer's data.
      try{
        if(!i.deferred&&!i.replied)await i.deferReply({flags:MessageFlags.Ephemeral});
        await i.editReply(errorScreen());
      }catch{/* A failed acknowledgement is never resent. */}
    }finally{if(locked)locked.busy=false;}
  }
  return {open,admin,handle,threads,close(){threads.close();for(const id of sessions.keys())remove(id);}};
}
