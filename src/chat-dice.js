import {randomInt} from 'node:crypto';
import {rollReply} from './roll-ui.js';
import {createDiceActivity} from './dice-activity.js';
import {routeDiceMessage} from './roll-route.js';
export {diceRequest,saizeRequest} from './dice-request.js';
export {rollDice,rollSaize} from './roll-ui.js';
import {PermissionFlagsBits as P,GatewayIntentBits,ApplicationFlagsBitField} from 'discord.js';
// Full content is requested only when Discord reports it is already enabled.
// Otherwise ordinary mention messages remain usable without privileged intent.
export async function configureDiceContent(client,loadApplication){
  if(client.options.intents.has(GatewayIntentBits.MessageContent))return true;
  try{const app=await loadApplication(),flags=new ApplicationFlagsBitField(app.flags);if(flags.has(ApplicationFlagsBitField.Flags.GatewayMessageContent)||flags.has(ApplicationFlagsBitField.Flags.GatewayMessageContentLimited)){client.options.intents=client.options.intents.add(GatewayIntentBits.MessageContent).freeze();return true;}}catch{}
  return false;
}

// Bundle only lookups that have not started yet. Once issued, even the next
// permission check for the same post must make a new read.
function simultaneousReads(){
  const waiting=new Map();
  return (key,load)=>{
    if(!waiting.has(key))waiting.set(key,Promise.resolve().then(()=>{waiting.delete(key);return load();}));
    return waiting.get(key);
  };
}
export function createChatDice({guild,enabled=()=>true,now=()=>performance.now(),random=randomInt,judge=null}={}){
  const managedJudge=typeof judge?.decide==='function',activity=createDiceActivity(now),read=simultaneousReads();
  const users=new Map(),seen=new Map();let pending=0,global={tokens:8,at:now()};
  return {snapshot:activity.snapshot,async onMessage(message){
    let outcome;
    try{
      if(!enabled()||message.guildId!==guild.id||message.author?.bot||message.webhookId||message.system||message.partial)return;
      const {id,channelId,content:originalContent}=message,userId=message.author?.id;
      if(![id,userId,channelId].every(v=>typeof v==='string'&&v.length>0))return;
      const route=routeDiceMessage(originalContent);
      if(!route||route.kind==='judge'&&(!managedJudge&&typeof judge!=='function'||judge?.enabled===false))return;
      const time=now();
      for(const [key,at] of seen){if(time-at<60000)break;seen.delete(key);}
      for(const [key,entry] of users){if(time-entry.at<60000)break;users.delete(key);}
      if(seen.has(id))return;
      const user=users.get(userId)??{tokens:3,at:time};
      const userTokens=Math.min(3,user.tokens+Math.max(0,time-user.at)/2000),globalTokens=Math.min(8,global.tokens+Math.max(0,time-global.at)/200);
      if(seen.size>=1000||users.size>=500&&!users.has(userId)||userTokens<1||globalTokens<1||pending>=4){activity.record('throttled');return;}
      seen.set(id,time);users.delete(userId);users.set(userId,{tokens:userTokens-1,at:time});global={tokens:globalTokens-1,at:time};pending++;
      try{
        let target,bot,channel;
        const live=signal=>!signal?.aborted&&enabled();
        const access=async signal=>{
          if(!live(signal))return false;
          const [member,currentBot,currentChannel]=await Promise.all([
            read(`member:${userId}`,()=>guild.members.fetch({user:userId,force:true})),
            read('bot',()=>guild.members.fetchMe({force:true})),
            read(`channel:${channelId}`,()=>guild.channels.fetch(channelId,{force:true})),
          ]);
          bot=currentBot;channel=currentChannel;
          return live(signal)&&member&&bot&&!member.user?.bot&&!member.pending&&channel?.guildId===guild.id&&
            channel.isTextBased?.()&&!channel.archived&&!channel.locked&&channel.permissionsFor(member)?.has(P.ViewChannel)&&
            channel.permissionsFor(bot)?.has([P.ViewChannel,P.ReadMessageHistory,channel.isThread?.()?P.SendMessagesInThreads:P.SendMessages]);
        };
        const verifySource=async signal=>{
          if(!await access(signal)||!live(signal))return false;
          target=await channel.messages.fetch({message:id,force:true,cache:false});
          const original=()=>target?.id===id&&target.guildId===guild.id&&target.channelId===channelId&&target.author?.id===userId&&
            target.content===originalContent&&!target.webhookId&&!target.author.bot&&!target.system&&!target.partial;
          // A cancelled or edited source never advances to another round of HTTP reads.
          return Boolean(live(signal)&&original()&&await access(signal)&&live(signal)&&original());
        };
        outcome='changed';
        if(route.kind==='judge'){
          activity.record('candidates');
          let stopped=false;
          const beforeRequest=async signal=>{
            try{const valid=await verifySource(signal);stopped=!valid;return valid;}catch{stopped=true;return false;}
          };
          const options={beforeRequest,guildId:guild.id,channelId};
          const approved=managedJudge?await judge.decide(route.text,options):await beforeRequest()&&await judge(route.text,options);
          if(approved!==true){if(!stopped)outcome=null;return;}
        }
        if(!await verifySource())return;
        const result=rollReply(route.request,random,{embed:channel.permissionsFor(bot)?.has(P.EmbedLinks)===true});
        outcome='unknown';
        await target.reply({...result,allowedMentions:{parse:[],repliedUser:false},failIfNotExists:true,nonce:id,enforceNonce:true});
        outcome=route.kind==='judge'?'assisted':route.request.error?'guide':'local';
      }finally{pending--;if(outcome)activity.record(outcome);}
    }catch{/* An unconfirmed reply is never repeated. */}
  }};
}
