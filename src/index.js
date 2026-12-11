import { Client, Events, GatewayIntentBits, ActivityType } from 'discord.js';
import { config } from './config.js';
import { loadLexicon } from './lexicon.js';
import { Store } from './store.js';
import { SpeechClient } from './stt.js';
import { VoiceManager } from './voice.js';
import { handleCommand } from './commands.js';
import { NicknameManager } from './nicknames.js';

let settings;
try { settings = config(); } catch (error) { console.error(error.message); process.exit(1); }
const memes = loadLexicon();
const store = new Store(settings.dbPath);
store.prune();
const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
  allowedMentions: { parse: [] } });
const speech = new SpeechClient(settings);
const nicknames = new NicknameManager({ client, store, guildId: settings.guildId });
const voice = new VoiceManager({ client, store, speech, memes, settings, nicknames });
const context = { store, speech, voice, nicknames, memes, settings };

client.once(Events.ClientReady, ready => {
  console.info(`AuraBot готов: ${ready.user.tag}. Команды: /join, /aura, /rules.`);
  ready.user.setActivity('/join · книга ауры', { type: ActivityType.Watching });
  nicknames.queueAll();
});
client.on(Events.InteractionCreate, interaction => { void handleCommand(interaction, context); });
client.on(Events.VoiceStateUpdate, (before, after) => {
  if (before.channelId && before.channelId !== after.channelId) voice.revoke(before.guild.id, before.id);
});
client.on(Events.Error, () => console.warn('Ошибка Discord Gateway. Проверьте сеть и доступность Discord.'));
const maintenance = setInterval(() => store.prune(), 6 * 60 * 60_000);
maintenance.unref();
let stopping = false;
function shutdown() {
  if (stopping) return;
  stopping = true;
  clearInterval(maintenance);
  voice.close();
  nicknames.close();
  client.destroy();
  store.close();
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
client.login(settings.token).catch(() => {
  console.error('Вход в Discord не выполнен. Проверьте DISCORD_TOKEN и сеть.');
  shutdown();
  process.exitCode = 1;
});
