import {ApplicationCommandType,SlashCommandBuilder,PermissionFlagsBits as P} from 'discord.js';
export const canConfigure=permissions=>permissions?.has(P.Administrator)===true;
export function commands() {
  return [
    new SlashCommandBuilder().setName('menu').setDescription('VC・予定表・シナリオ検索・画像工房などを開く（自分だけに表示）').addStringOption(option=>option.setName('操作').setDescription('カレンダー・ずんだもん等で探して選択。省略でメニューを表示').setAutocomplete(true).setMaxLength(100)),
    new SlashCommandBuilder().setName('admin').setDescription('サーバーの設定・予定表・Botの更新を管理する（管理者専用）').setDefaultMemberPermissions(P.Administrator).addStringOption(option=>option.setName('操作').setDescription('同期・更新・Jev等で探して選択。省略で管理メニューを表示').setAutocomplete(true).setMaxLength(100)),
  ];
}

const retiredCommands=new Set(['vc','game','read','vc-panel','vc設定','管理','ゲーム','chips']);

export async function registerCommands(guild){
  // Only remove obsolete chat commands after every replacement is usable.
  const current=[...(await guild.commands.fetch()).values()];
  const slash=c=>c.type===undefined||c.type===ApplicationCommandType.ChatInput;
  let changed=0,retired=0;
  for(const command of commands()){
    const data=command.toJSON();
    const existing=current.find(c=>slash(c)&&c.name===data.name);
    // Builders include optional keys set to undefined. Compare the API shape
    // so discord.js sees the same absent fields as in the registration body.
    if(existing?.equals?.(JSON.parse(JSON.stringify(data)),true)&&!existing.nsfw)continue;
    await guild.commands.create(data);changed++;
  }
  for(const old of current)if(slash(old)&&retiredCommands.has(old.name)){await old.delete();retired++;}
  return {changed,retired};
}
