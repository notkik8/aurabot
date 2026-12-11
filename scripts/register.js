import { REST, Routes } from 'discord.js';
import { commands } from '../src/commands.js';
import { config } from '../src/config.js';

try {
  const settings = config();
  console.info(`Регистрирую команды: приложение ${settings.clientId}, сервер ${settings.guildId}.`);
  await new REST({ version: '10' }).setToken(settings.token).put(
    Routes.applicationGuildCommands(settings.clientId, settings.guildId), { body: commands });
  console.info(`Зарегистрировано ${commands.length} slash-команд. Открой Discord и введи /join.`);
} catch (error) {
  const code = Number.isInteger(error.code) ? error.code : null;
  if (error.status) console.error(`Discord HTTP ${error.status}${code === null ? '' : `, код ${code}`}.`);
  if (error.status === 401 || code === 50014) {
    console.error('Токен не принят. Вставь актуальный Bot Token в DISCORD_TOKEN файла .env.');
  } else if (code === 50001) {
    console.error('Нет доступа к серверу. Пригласи бота на нужный Discord-сервер с bot и applications.commands. '
      + 'В DISCORD_GUILD_ID нужен ID этого сервера; DISCORD_CLIENT_ID и токен должны быть от одного приложения.');
  } else if (code === 50013 || code === 50026) {
    console.error('Недостаточно разрешений приложения. Повтори приглашение с bot и applications.commands на нужный сервер.');
  } else if (code === 40333) {
    console.error('Cloudflare блокирует запрос с этого VPS. Проверь доступ VPS к Discord API.');
  } else {
    console.error('Регистрация не выполнена. Проверь .env, приглашение бота на сервер и сеть.');
  }
  process.exitCode = 1;
}
