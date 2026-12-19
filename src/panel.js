import {ChannelType} from 'discord.js';
import {panel} from './ui.js';
export class PanelError extends Error{}
function verifyMessage(message,guild,c){
  if(!message||message.id!==c.panel.messageId||message.channelId!==c.lobbyId||!guild.members.me?.id||message.author?.id!==guild.members.me.id||
    !message.components?.some(row=>row.components?.some(control=>control.customId==='vc:open'))){
    throw new PanelError('保存した投稿がこのBotの入室パネルか確認できません。ロビーの既存の投稿を確認してください。');
  }
}

export function createPanelRefresher({settings,guild,active=()=>true}) {
  let tail=Promise.resolve();
  async function refresh(create,authorize) {
    if(!active())return;
    await authorize();
    const c=settings.get();
    if(!c.lobbyId)throw new Error('先に /admin の「VC設定」でロビーを設定してください。');
    const lobby=await guild.channels.fetch(c.lobbyId,{force:true});
    if(!lobby||lobby.id!==c.lobbyId||lobby.guildId!==guild.id||lobby.type!==ChannelType.GuildVoice)throw new PanelError('ロビーVCが見つかりません。再設定してください。');
    if(c.panel?.channelId===c.lobbyId) {
      try {
        const message=await lobby.messages.fetch({message:c.panel.messageId,force:true,cache:false});
        verifyMessage(message,guild,c);
        await authorize();
        const current=settings.get();
        if(current.lobbyId!==c.lobbyId||current.panel?.messageId!==c.panel.messageId)throw new PanelError('設置先が変わりました。画面を開き直してください。');
        if(active())await message.edit(panel(current));return;
      } catch(error) {if(error.code!==10008)throw error;}
    }
    if(!create)return c.panel?{failed:1}:undefined;
    await authorize();
    if(!active())return;
    const message=await lobby.send(panel(c));
    try {
      await settings.update(next=>{
        if(next.lobbyId!==c.lobbyId)throw new Error('設置中にロビーが変更されました。設置をやり直してください。');
        next.panel={channelId:c.lobbyId,messageId:message.id};
      },authorize);
    } catch(error) {
      try {await message.delete();}catch{}
      throw error;
    }
  }
  return (create=false,authorize=()=>{})=>{
    const run=tail.then(()=>refresh(create,authorize));
    tail=run.catch(()=>{});return run;
  };
}
