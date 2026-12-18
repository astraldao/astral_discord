import {ActionRowBuilder,ButtonBuilder,ButtonStyle,StringSelectMenuBuilder,escapeMarkdown,MessageFlags,ChannelType,PermissionFlagsBits as P} from 'discord.js';
import {GameSessions} from './game-sessions.js';
import {themed,menuHomeButton} from './ui.js';
import {compareAgenda} from './schedule-agenda.js';
import {ScheduleError} from './schedule-errors.js';
const {payload}=themed('schedule');

const text=value=>escapeMarkdown(value).replace(/@/g,'＠');
const failure=message=>new ScheduleError(message);
const row=(...items)=>new ActionRowBuilder().addComponents(...items);
const button=(s,action,label)=>new ButtonBuilder().setCustomId(`calendars:${s.id}:${s.turn}:${action}`).setLabel(label).setStyle(ButtonStyle.Secondary);
export async function sharedScheduleAccess(guild,i){
  let member,channel,bot;
  try{[member,channel,bot]=await Promise.all([guild.members.fetch({user:i.user.id,force:true}),guild.channels.fetch(i.channelId,{force:true}),guild.members.fetchMe({force:true})]);}
  catch{throw failure('このチャンネルの権限を確認できませんでした。少し待ってからメニューを開き直してください。');}
  if(channel?.type!==ChannelType.GuildText||(channel.guildId??channel.guild?.id)!==guild.id)throw failure('予定表が共有されているテキストチャンネルで開いてください。');
  if(!channel.permissionsFor(member)?.has([P.ViewChannel,P.ReadMessageHistory]))throw failure('このチャンネルの閲覧・メッセージ履歴の権限を確認してください。');
  if(!channel.permissionsFor(bot)?.has([P.ViewChannel,P.ReadMessageHistory]))throw failure('Botにこのチャンネルの閲覧・メッセージ履歴の権限が必要です。');
  return {channel,bot};
}
export async function sharedScheduleMessage(channel,bot,publication){
  let message;try{message=await channel.messages.fetch({message:publication.messageId,force:true,cache:false});}
  catch{throw failure('元の共有投稿を確認できませんでした。管理者に投稿の復旧を依頼してください。');}
  if(message.author?.id!==bot.id||!message.components?.some(r=>r.components.some(b=>b.customId===`schedule:panel:${publication.id}`)))throw failure('元の予定表の投稿を確認できませんでした。管理者に投稿の復旧を依頼してください。');
  return message;
}

// List only verified publications in the invoking channel, never server-wide data.
export function createSharedScheduleController({guild,store,openCalendar,now=()=>Date.now(),access=i=>sharedScheduleAccess(guild,i)}={}){
  const sessions=new GameSessions(now),scans=new Map();
  const get=(id,i)=>{const s=sessions.get(id,i.user.id);if(s.channelId!==i.channelId)throw failure('元のチャンネルから操作してください。');return s;};
  const current=s=>{
    if(!s.publications.length)return [];
    const available=new Map();
    for(const c of store.metadata())for(const p of c.publications){
      if(p.status==='ready'&&p.channelId===s.channelId)available.set(p.id,{...p,calendarId:c.id,title:c.title,count:c.count});
    }
    return s.publications.flatMap(verified=>{
      const p=available.get(verified.id);
      return p&&p.messageId===verified.messageId&&p.calendarId===verified.calendarId?[p]:[];
    });
  };
  function screen(s,fresh=true){
    const all=current(s),count=Math.max(1,Math.ceil(all.length/10));s.page=Math.max(0,Math.min(count-1,s.page));const items=all.slice(s.page*10,(s.page+1)*10);
    const time=now();
    // Paging must not expose new events until the source posts have been verified again.
    const sources=fresh?all:all.filter(p=>s.agenda.some(a=>a.publicationId===p.id));
    const highlights=sources.flatMap(p=>store.highlights(p.calendarId,time)
      .filter(e=>fresh||s.agenda.some(a=>a.publicationId===p.id&&a.id===e.id&&a.revision===e.revision))
      .map(event=>({...event,publication:p}))).sort(compareAgenda).slice(0,3);
    s.agenda=highlights.map(({publication,id,revision})=>({publicationId:publication.id,id,revision}));
    const summary=highlights.map(event=>`**${event.label}** · ${text(event.title)}\n${text(event.publication.title)}${event.active?'':` · <t:${Math.floor(event.start/1000)}:R>`}`).join('\n\n');
    const body=all.length?`${summary?`${summary}\n\n`:''}共有予定表 **${all.length}件** · 日本時間${count>1?` · ${s.page+1}/${count}ページ`:''}`:'確認できる共有予定表がありません。管理者が /admin → 予定表 → 予定表を選択 → 共有・投稿 から、このチャンネルに共有してください。';
    return {...payload('📅  このチャンネルの予定表',body,{components:[
      ...(items.length?[row(new StringSelectMenuBuilder().setCustomId(`calendars:${s.id}:${s.turn}:select`).setPlaceholder('共有予定表を選ぶ').addOptions(...items.map(p=>({label:p.title,value:p.id,description:`予定 ${p.count}件 · ${p.month}の共有投稿`}))))]:[]),
      ...(highlights.length?[row(new StringSelectMenuBuilder().setCustomId(`calendars:${s.id}:${s.turn}:agenda`).setPlaceholder('直近の予定を開く').addOptions(highlights.map((event,index)=>({label:event.title,value:String(index),description:`${event.label} · ${event.publication.title}`}))))]:[]),
      ...(count>1?[row(button(s,'prev','前へ').setDisabled(s.page===0),button(s,'next','次へ').setDisabled(s.page===count-1))]:[]),
      row(button(s,'refresh','共有投稿を確認'),menuHomeButton()),
    ]}),attachments:[]};
  }
  async function ack(i){if(i.deferred||i.replied)return;if(i.message?.flags?.has(MessageFlags.Ephemeral))await i.deferUpdate();else await i.deferReply({flags:MessageFlags.Ephemeral});}
  async function error(i,error){
    const m={...payload('📅  共有予定表',error instanceof ScheduleError?error.message:'予定表を開けませんでした。閲覧権限を確認してメニューから開き直してください。',{state:'warning',components:[row(menuHomeButton())]}),attachments:[]};
    if(i.deferred||i.replied)await i.editReply(m);else await i.reply({...m,flags:MessageFlags.Ephemeral});
  }
  function scan(channel,bot){
    if(scans.has(channel.id))return scans.get(channel.id);
    if(scans.size>=4)throw failure('共有投稿を確認中です。少し待ってから開き直してください。');
    const job=Promise.resolve().then(async()=>{
      const calendars=store.metadata().map(c=>c.publications.filter(p=>p.channelId===channel.id&&p.status==='ready').map(p=>({...p,calendarId:c.id}))).filter(items=>items.length),found=[];
      for(let at=0;at<calendars.length;at+=3){
        const batch=await Promise.all(calendars.slice(at,at+3).map(async publications=>{
          for(const p of publications){try{await sharedScheduleMessage(channel,bot,p);return {id:p.id,calendarId:p.calendarId,messageId:p.messageId};}catch{}}
          return null;
        }));found.push(...batch.filter(Boolean));
      }
      return found;
    });
    scans.set(channel.id,job);void job.finally(()=>{if(scans.get(channel.id)===job)scans.delete(channel.id);}).catch(()=>{});return job;
  }
  return {sessions,async open(i){try{
    await ack(i);const {channel,bot}=await access(i);
    const s=sessions.create(i.user.id);Object.assign(s,{channelId:i.channelId,turn:0,page:0,publications:[],busy:true});
    try{s.publications=await scan(channel,bot);await access(i);get(s.id,i);await i.editReply(screen(s));}finally{s.busy=false;}
  }catch(e){await error(i,e);}},async handle(i){let s,locked=false;try{
    await ack(i);const [,id,turn,action]=i.customId.split(':');s=get(id,i);if(s.busy)throw failure('共有投稿を確認中です。少し待ってから操作してください。');s.busy=true;locked=true;
    const {channel,bot}=await access(i);get(id,i);if(String(s.turn)!==turn)throw failure('古い画面です。メニューの「予定表」から開き直してください。');
    if(action==='select'||action==='agenda'){
      const value=i.values?.[0],event=action==='agenda'&&typeof value==='string'&&/^[0-2]$/.test(value)?s.agenda?.[Number(value)]:null;
      const selected=action==='agenda'?event?.publicationId:value;
      if(i.values?.length!==1||!current(s).some(p=>p.id===selected))throw failure('共有予定表を選び直してください。');
      s.turn++;await openCalendar(i,selected,event);return;
    }
    if(action==='refresh')s.publications=await scan(channel,bot);
    else if(action==='prev'||action==='next')s.page+=action==='prev'?-1:1;
    else throw failure('予定表の一覧から操作してください。');
    await access(i);get(id,i);s.turn++;await i.editReply(screen(s,action==='refresh'));
  }catch(e){await error(i,e);}finally{if(locked)s.busy=false;}}};
}
