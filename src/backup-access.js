import {PermissionFlagsBits as P} from 'discord.js';
import {backupFault} from './backup-fault.js';

// Voice states identify who must be checked. They are never a permission cache.
function listeners(guild,voiceId,channel){
  const ids=new Set();
  if(guild.voiceStates?.cache){
    for(const state of guild.voiceStates.cache.values())if(state.channelId===voiceId)ids.add(state.id);
  }else if(channel){
    for(const member of channel.members.values())if(!member.user.bot)ids.add(member.id);
  }
  return ids;
}

export function createBackupAccess(guild,now=()=>performance.now()){
  let blockedUntil=0;
  const requests=[];
  const fetchMember=id=>guild.members.fetch({user:id,force:true});
  async function checkMembers(s){
    const botId=guild.client?.user?.id,ids=listeners(guild,s.voiceId);
    ids.add(s.owner);ids.add(botId);
    const at=now();
    while(requests.length&&at-requests[0]>=60000)requests.shift();
    // Request only these IDs, never the guild roster. Leave gateway capacity
    // for the other guild and for normal voice/presence events.
    if(botId&&guild.voiceStates?.cache&&guild.shard?.send&&ids.size<=100&&requests.length<36&&at>=blockedUntil){
      requests.push(at);
      try{
        const members=await guild.members.fetch({user:[...ids],force:true,withPresences:false,time:1200});
        if(members?.get?.(s.owner)?.id===s.owner&&members.get(botId)?.id===botId)
          return {owner:members.get(s.owner),bot:members.get(botId),members};
      }catch{/* Retry read-only checks via REST if targeted gateway lookup is unavailable. */}
      blockedUntil=now()+60000;
    }
    s.abort?.signal.throwIfAborted();
    const [owner,bot]=await Promise.all([fetchMember(s.owner),guild.members.fetchMe({force:true})]);
    return {owner,bot,members:new Map([[owner.id,owner],[bot.id,bot]])};
  }

  return async s=>{
    const source=guild.channels.fetch(s.textId,{force:true});
    const [text,voice,{owner,bot,members}]=await Promise.all([
      source,s.textId===s.voiceId?source:guild.channels.fetch(s.voiceId,{force:true}),checkMembers(s),
    ]);
    s.abort?.signal.throwIfAborted();
    if(owner.voice.channelId!==s.voiceId)throw backupFault(null,'OWNER');
    if(!text?.permissionsFor(bot)?.has(P.ViewChannel)||!voice?.permissionsFor(bot)?.has([P.ViewChannel,P.Connect,P.Speak])||bot.voice.serverMute)throw backupFault(null,'ACCESS');
    // Include arrivals during either request, even if the member is not in the SDK cache.
    const present=()=>listeners(guild,s.voiceId,voice);
    const missing=[...present()].filter(id=>!members.has(id));
    if(missing.length)await Promise.all(missing.map(async id=>members.set(id,await fetchMember(id))));
    s.abort?.signal.throwIfAborted();
    if(owner.voice.channelId!==s.voiceId)throw backupFault(null,'OWNER');
    const audience=present();
    if(!audience.has(s.owner))throw backupFault(null,'AUDIENCE');
    for(const id of audience){
      const member=members.get(id);
      if(member?.id!==id||!member.user||!member.user.bot&&!text.permissionsFor(member)?.has(P.ViewChannel))throw backupFault(null,'AUDIENCE');
    }
  };
}
