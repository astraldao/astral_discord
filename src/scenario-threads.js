import {randomBytes} from 'node:crypto';
import {ChannelType,GatewayIntentBits,MessageFlags,PermissionFlagsBits as P,ThreadAutoArchiveDuration} from 'discord.js';
import {threadCard,threadWelcome} from './scenario-cards.js';
import {scenarioId,invalidScenario} from './scenario-record.js';

const prefix='🌙 シナリオ相談',ttl=20*60000;
const token=()=>randomBytes(12).toString('hex');
const rejection='この相談は終了したか、利用できる方・操作が変わりました。/menu から確認してください。';
const missing='通常のテキストチャンネルで開いてください。Botの「プライベートスレッドの作成」「スレッドでメッセージを送信」「埋め込みリンク」と、双方の閲覧・履歴・スレッド送信権限を確認してください。フォーム検索も使えます。';
const ensure=ok=>{if(!ok)throw invalidScenario();};
const ephemeral={flags:MessageFlags.Ephemeral};
const plain=content=>({content,allowedMentions:{parse:[],repliedUser:false}});
const quiet=fn=>Promise.resolve().then(fn).catch(()=>{});
const permissions=(channel,member,needs)=>needs.every(flag=>channel.permissionsFor(member)?.has(flag)===true);
const common=[P.ViewChannel,P.ReadMessageHistory,P.SendMessagesInThreads];

export function createScenarioThreads({guild,service,active,now,client=guild.client}){
  const rooms=new Map(),opening=new Set(),cooldowns=new Map();
  let closed=false,working=0;
  const canRun=()=>!closed&&active();
  const bot=()=>client?.user?.id;
  const needsMention=()=>!client?.options?.intents?.has(GatewayIntentBits.MessageContent);
  const mine=t=>t?.type===ChannelType.PrivateThread&&t.guildId===guild.id&&t.ownerId===bot()&&scenarioId(t.id);
  const live=s=>canRun()&&rooms.get(s.ctx.channel)===s&&s.expires>now();
  function forget(s){
    if(rooms.get(s.ctx.channel)!==s)return;
    rooms.delete(s.ctx.channel);clearTimeout(s.timer);s.key=null;
  }
  function touch(s){
    clearTimeout(s.timer);s.expires=now()+ttl;
    s.timer=setTimeout(()=>forget(s),ttl).unref();
  }
  async function parentAccess(ctx,authorize){
    const [parent,member,me]=await Promise.all([guild.channels.fetch(ctx.channel,{force:true}),
      guild.members.fetch({user:ctx.user,force:true}),guild.members.fetchMe({force:true})]);
    ensure(parent?.id===ctx.channel&&parent.guildId===guild.id&&parent.type===ChannelType.GuildText&&
      me?.id===bot()&&member?.id===ctx.user&&!member.user?.bot&&!member.pending&&
      permissions(parent,member,[...common,P.UseApplicationCommands])&&
      permissions(parent,me,[...common,P.CreatePrivateThreads,P.EmbedLinks])&&canRun()&&await authorize()===true);
    return parent;
  }
  async function access(s,original){
    ensure(live(s));
    const {user,channel}=s.ctx;
    const [t,member,me]=await Promise.all([guild.channels.fetch(channel,{force:true}),
      guild.members.fetch({user,force:true}),guild.members.fetchMe({force:true})]);
    ensure(mine(t)&&t.id===channel&&t.parentId===s.parent&&!t.archived&&!t.locked&&t.invitable===false&&
      member?.id===user&&!member.user?.bot&&!member.pending&&me?.id===bot()&&
      permissions(t,member,[...common,P.UseApplicationCommands])&&permissions(t,me,[...common,P.EmbedLinks]));
    const [joined,post]=await Promise.all([t.members.fetch({member:user,force:true,cache:false}),
      original?t.messages.fetch({message:original.id,force:true,cache:false}):null]);
    ensure(joined?.id===user&&live(s));
    if(original)ensure(post?.id===original.id&&post.guildId===guild.id&&post.channelId===channel&&
      post.author?.id===user&&!post.webhookId&&!post.author.bot&&post.content===original.content);
    return t;
  }
  const link=s=>`[専用スレッドを開く](https://discord.com/channels/${guild.id}/${s.ctx.channel}) · ${s.local?'DBのみ':'AIで対話'}`;
  async function start(ctx,local,authorize){
    if(!canRun()||ctx.guild!==guild.id||![ctx.channel,ctx.user,ctx.guild,bot()].every(scenarioId))return missing;
    if(opening.has(ctx.user))return 'スレッドを準備中です。少し待ってから開いてください。';
    opening.add(ctx.user);
    let room,created;
    try{
      for(const s of rooms.values()){
        if(!live(s)){forget(s);continue;}
        if(s.ctx.user!==ctx.user)continue;
        await access(s);
        ensure(await authorize()===true&&live(s));
        if(s.local!==local)return '別のモードで相談中です。先に「終了」と送ってから切り替えてください。\n'+link(s);
        return link(s);
      }
      for(const [user,until] of cooldowns)if(until<=now())cooldowns.delete(user);
      if(cooldowns.has(ctx.user))return '作成を試みた直後です。スレッド一覧を確認し、1分ほど待ってください。';
      if(rooms.size+opening.size>30)return '相談が混み合っています。フォーム検索も使えます。';
      if(!local&&!service.online)return 'AIでの対話はお休み中です。「DBで対話」が使えます。';
      const parent=await parentAccess(ctx,authorize);
      cooldowns.set(ctx.user,now()+60000);
      created=await parent.threads.create({name:prefix,type:ChannelType.PrivateThread,invitable:false,autoArchiveDuration:ThreadAutoArchiveDuration.OneHour});
      ensure(mine(created)&&created.parentId===parent.id&&created.invitable===false&&!created.archived&&!rooms.has(created.id));
      await parentAccess(ctx,authorize);
      await created.members.add(ctx.user);
      ensure(canRun()&&await authorize()===true);
      room={parent:ctx.channel,ctx:{...ctx,channel:created.id},local,state:{asking:'players'},count:0,seen:new Set(),tail:Promise.resolve()};
      rooms.set(created.id,room);touch(room);
      const t=await access(room);
      await t.send(threadWelcome(local,needsMention()));
      ensure(live(room)&&await authorize()===true);
      return link(room)+'\n'+(needsMention()?'投稿の先頭にBotをメンションしてください。':'メンションせず、そのまま相談できます。');
    }catch{
      if(room)forget(room);
      if(created&&mine(created))await quiet(()=>created.setArchived(true));
      return created?'スレッドの準備を完了できませんでした。作成済みのスレッドと権限を確認してください。':missing;
    }finally{opening.delete(ctx.user);}
  }
  async function run(s,value,original,button){
    const ending=s.ending&&s.ending===original?.id;
    let typing=false;
    const check=async()=>{
      ensure(!s.ending||ending);
      const t=await access(s,original);
      ensure(!s.ending||ending);
      if(!button&&!typing&&!ending){typing=true;void quiet(()=>t.sendTyping());}
      return true;
    };
    let sending=false;
    try{
      if(!live(s))return;
      const result=await service.turn(s.ctx,value,s.state,s.local,check);
      const t=await access(s,original);
      if(s.ending&&!ending)return;
      if(result.state.dbOnly)s.local=true;
      const key=token(),payload=threadCard(result,key,now());
      sending=true;
      if(button&&value==='保存'){
        await button.editReply(payload);
      }else{
        if(original)payload.reply={messageReference:original.id,failIfNotExists:true};
        payload.allowedMentions={parse:[],repliedUser:false};
        if(result.kind==='end')forget(s);
        await t.send(payload);
        if(result.kind==='end'){await quiet(()=>t.setArchived(true));return;}
      }
      if(live(s)){
        if(payload.components?.length)s.key=key;
        else if(result.state!==s.state)s.key=null;
        s.state=result.state;
        touch(s);
      }
    }catch{
      // Do not retry a send with an unknown outcome. Ephemeral feedback is
      // possible for buttons, but never fall back to a parent channel.
      if(!sending&&!button&&live(s)&&!s.ending)await quiet(async()=>{
        const t=await access(s,original);
        await t.send({...plain('うまく検索できませんでした。個人情報を含めず、人数や好きな雰囲気を短く教えてください。'),reply:{messageReference:original.id,failIfNotExists:true}});
      });
      if(button)await quiet(()=>button.deferred&&value==='保存'?button.editReply(plain(rejection)):button.followUp({...plain(rejection),...ephemeral}));
    }
  }
  function enqueue(s,value,original,button){
    working++;s.count++;
    const immediate=s.ending&&s.ending===original?.id;
    const task=(immediate?Promise.resolve():s.tail).then(()=>run(s,value,original,button)).finally(()=>{
      working--;s.count--;if(immediate&&live(s))delete s.ending;
    });
    s.tail=task.catch(()=>{});
    return task;
  }
  function message(m){
    const s=rooms.get(m.channelId);
    // Keep bot-created private consultation threads out of dice and speech,
    // including after a timeout or a process restart. No other channel is read.
    if(!s)return m.channel?.type===ChannelType.PrivateThread&&mine(m.channel)&&m.channel.name===prefix;
    if(!live(s)){forget(s);return true;}
    if(m.guildId!==guild.id||m.author?.id!==s.ctx.user||m.author.bot||m.system||m.webhookId||m.partial||
      !scenarioId(m.id)||!mine(m.channel)||m.channel.id!==s.ctx.channel||s.seen.has(m.id)||typeof m.content!=='string')return true;
    const mention=new RegExp(`^<@!?${bot()}>\\s*`,'u');
    if(needsMention()&&!mention.test(m.content.trim()))return true;
    const value=m.content.trim().replace(mention,'').trim();
    if(!value||s.ending)return true;
    if(/^終了[。!！]*$/u.test(value))s.ending=m.id;
    else if(s.count>=3)return true;
    s.seen.add(m.id);if(s.seen.size>50)s.seen.delete(s.seen.values().next().value);
    void enqueue(s,value,{id:m.id,channel:m.channel,content:m.content});
    return true;
  }
  async function handle(i){
    const match=i.customId?.match(/^scenario:talk:([a-f0-9]{24}):(detail|similar|save)$/u),s=rooms.get(i.channelId);
    const valid=()=>match&&i.isButton()&&s&&live(s)&&s.ctx.user===i.user.id&&i.guildId===guild.id&&s.key===match[1]&&!s.count;
    if(!valid())return i.reply({...plain(rejection),...ephemeral});
    const value={detail:'詳しく',similar:'似た作品',save:'保存'}[match[2]];
    if(value==='保存')await i.deferReply(ephemeral);else await i.deferUpdate();
    if(!valid())return value==='保存'?i.editReply(plain(rejection)):i.followUp({...plain(rejection),...ephemeral});
    await enqueue(s,value,null,i);
  }
  return {start,message,handle,get busy(){return working>0||opening.size>0;},
    drop(id){const room=rooms.get(id);if(room)forget(room);},
    close(){closed=true;for(const s of rooms.values())forget(s);cooldowns.clear();},
  };
}
