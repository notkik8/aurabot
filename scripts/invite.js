import { PermissionFlagsBits, PermissionsBitField } from 'discord.js';

const id = process.env.DISCORD_CLIENT_ID?.trim();
if (!/^\d{17,22}$/.test(id ?? '')) {
  console.error('Сначала заполни DISCORD_CLIENT_ID в .env.'); process.exitCode = 1;
} else {
  const permissions = new PermissionsBitField([
    PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages,
    PermissionFlagsBits.EmbedLinks, PermissionFlagsBits.Connect, PermissionFlagsBits.ManageNicknames,
  ]);
  const url = new URL('https://discord.com/oauth2/authorize');
  url.searchParams.set('client_id', id);
  url.searchParams.set('scope', 'bot applications.commands');
  url.searchParams.set('permissions', permissions.bitfield.toString());
  if (process.env.DISCORD_GUILD_ID) url.searchParams.set('guild_id', process.env.DISCORD_GUILD_ID);
  console.info(`Пригласи бота по этой ссылке:\n${url}`);
}
