import {SlashCommandBuilder,PermissionFlagsBits as P} from 'discord.js';
export const canConfigure=permissions=>permissions?.has(P.Administrator)===true;
export function commands() {
  return [
    new SlashCommandBuilder().setName('menu').setDescription('VC・読み上げ・予定表・画像工房などを開く（自分だけに表示）').addStringOption(option=>option.setName('操作').setDescription('カレンダー・ずんだもん等で探して選択。省略でメニューを表示').setAutocomplete(true).setMaxLength(100)),
    new SlashCommandBuilder().setName('admin').setDescription('サーバーの設定・予定表・Botの更新を管理する（管理者専用）').setDefaultMemberPermissions(P.Administrator).addStringOption(option=>option.setName('操作').setDescription('同期・更新・Jev等で探して選択。省略で管理メニューを表示').setAutocomplete(true).setMaxLength(100)),
  ];
}

const retiredCommands=new Set(['vc','game','read','vc-panel','vc設定','管理','ゲーム','chips']);

export async function registerCommands(guild){
  // Keep existing commands until every replacement has registered successfully.
  for(const command of commands())await guild.commands.create(command.toJSON());
  for(const old of (await guild.commands.fetch()).values())if(retiredCommands.has(old.name))await old.delete();
}
