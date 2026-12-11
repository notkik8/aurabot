import { REST, Routes } from 'discord.js';
import { commands } from '../src/commands.js';
import { config } from '../src/config.js';

try {
  const settings = config();
  await new REST({ version: '10' }).setToken(settings.token).put(
    Routes.applicationGuildCommands(settings.clientId, settings.guildId), { body: commands });
  console.info(`Зарегистрировано ${commands.length} slash-команд. Открой Discord и введи /join.`);
} catch (error) {
  console.error(error.status ? `Discord вернул HTTP ${error.status}. Проверь токен, Application ID и ID сервера.`
    : 'Регистрация не выполнена. Проверь .env, приглашение бота на сервер и сеть.');
  process.exitCode = 1;
}
