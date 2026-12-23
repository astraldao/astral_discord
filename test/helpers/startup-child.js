// Offline worker fixture. No socket, token, real guild or application request.
import {Client,ChannelType,Collection} from 'discord.js';
import {mkdir,writeFile} from 'node:fs/promises';
import {ScheduleStore} from '../../src/schedule-store.js';
import {A,B,D,G,M,S,T,U,R,fakeGuild,sourceThread,sourceMessage} from './server-network-fixture.js';

const scheduled=new ScheduleStore('data/schedules.json');
await mkdir('data',{recursive:true});
const id=await scheduled.create('架空の予定表'),post=await scheduled.reserve(id,D,'2000-01',undefined,G);
await scheduled.complete(post,T);
await writeFile('data/server-network.json',JSON.stringify({version:1,primary:G,sub:S,links:[],copies:[]}));
await writeFile('data/settings.json',JSON.stringify({version:1,lobbyId:A,targetIds:[],voice:false,enforce:false,seconds:5,panel:{channelId:A,messageId:M}}));

const edit=Promise.withResolvers(),sub=Promise.withResolvers(),send=type=>process.send({type});
const {g:main}=fakeGuild(G),{g:other}=fakeGuild(S);
for(const guild of [main,other])guild.commands={create:async c=>c,fetch:async()=>{
  if(guild===other)setImmediate(()=>send('sub-registered'));
  return new Collection();
}};
main.channels.cache.set(A,{id:A,guildId:G,type:ChannelType.GuildVoice,messages:{
 async fetch(){return {id:M,channelId:A,author:{id:B},components:[{components:[{customId:'vc:open'}]}],async edit(){send('editing-lobby');await edit.promise;}};}
}});
main.channels.cache.set(D,{id:D,type:ChannelType.GuildText,guildId:G,isTextBased:()=>true,permissionsFor:()=>({has:()=>true}),messages:{
 async fetch(){return {id:T,author:{id:B},channelId:D,components:[{components:[{customId:`schedule:panel:${post}`}]}],async edit(){send('editing-calendar');}};}
}});
const consult=sourceThread(main,R,D);
Object.assign(consult,{type:ChannelType.PrivateThread,ownerId:B,invitable:false,sendTyping:async()=>{},
  members:{add:async id=>{if(id!==U)throw new Error();},fetch:async()=>({id:U})},
  onSend:async sent=>{process.send({type:sent.reply?'chat-result':'chat-welcome',title:sent.embeds[0].toJSON().title});},
});
main.channels.cache.get(D).threads={create:async options=>{
  if(options.type!==ChannelType.PrivateThread||options.invitable!==false)throw new Error();
  consult.name=options.name;return consult;
}};
let client;
Client.prototype.login=async function(){
  client=this;
  this.user={id:B,tag:'fixture',displayAvatarURL:()=>null,setPresence:()=>{}};
  this.application={async fetch(){send('profile');return {description:'fixture'};},async edit(){}};
  this.guilds.fetch=async id=>{
    if(id===G)return main;
    if(id===S){send('loading-sub');await sub.promise;return other;}
    throw new Error('unexpected guild');
  };
  this.destroy=async()=>{};
  this.emit('clientReady');
};
process.on('message',m=>{
  if(m.type==='resolve'){edit.resolve();sub.resolve();}
  if(m.type==='dialogue')client.emit('messageCreate',sourceMessage(consult,M,m.text));
  if(m.type==='scenario'){
    const {action,customId}=m;
    client.emit('interactionCreate',{
      guildId:G,channelId:D,user:{id:U},commandName:'menu',customId,isChatInputCommand:()=>action==='menu'||action==='again',
      isModalSubmit:()=>action==='submit',isButton:()=>action==='local'||action==='talklocal',isAnySelectMenu:()=>false,isStringSelectMenu:()=>false,
      options:{getString:()=> 'scenario'},fields:{getTextInputValue:()=> '3PL シティ'},
      message:customId?{flags:{has:()=>true}}:undefined,
      async deferReply(){this.deferred=true;},async deferUpdate(){this.deferred=true;},
      async showModal(form){this.replied=true;process.send({type:'form',id:form.toJSON().custom_id});},
      async editReply(payload){
        const title=payload.embeds[0].toJSON().title;
        if(title.includes('検索中'))return;
        const controls=payload.components.flatMap(c=>c.toJSON().components);
        process.send({type:'screen-'+action,title,id:controls.find(c=>c.custom_id.endsWith(action==='again'?':talklocal':':local'))?.custom_id});
      },
    });
  }
  if(m.type==='suggest')client.emit('interactionCreate',{guildId:m.guildId,isAutocomplete:()=>true,commandName:'menu',
    options:{getFocused:()=>({name:'操作',value:'ずんだもん'})},
    respond:async rows=>process.send({type:'suggestion',request:m.request,value:rows[0]?.value??null})});
});
await import('../../src/index.js');
