import test from 'node:test';
import assert from 'node:assert/strict';
import { handleCommand } from '../src/commands.js';
import { Store } from '../src/store.js';
import { loadLexicon, matchMemes } from '../src/lexicon.js';
import { dayKey } from '../src/economy.js';

test('aura card and leaderboard show personal emoji and an honest signed penalty', async () => {
  const store = new Store(':memory:');
  const memes = loadLexicon();
  const settings = { guildId: 'g', timeZone: 'Europe/Moscow', dailyCap: 300 };
  const described = [];
  const context = { store, memes, settings, nicknames: { request() {},
    async describe(guildId, userId) { described.push([guildId, userId]); return 'Участие включено, проверяется очередь ников.'; },
  } };
  const at = Date.now();
  const text = 'пантера пантера пантера пантера';
  async function render(name) {
    let response;
    await handleCommand({ isChatInputCommand: () => true, inGuild: () => true,
      guildId: 'g', user: { id: 'u' }, guild: { members: { fetch: async () => ({ id: 'u' }) } },
      commandName: name, options: { getUser: () => null, getString: () => null },
      deferReply: async () => {}, editReply: async value => { response = value; },
    }, context);
    return response.embeds[0].toJSON();
  }
  try {
    store.setConsent('g', 'u', true);
    store.db.prepare('UPDATE profiles SET total=50 WHERE guild_id=? AND user_id=?').run('g', 'u');
    store.award({ guildId: 'g', userId: 'u', date: dayKey(at), at, text,
      matches: matchMemes(text, memes), confidence: 0.95, quests: [] });
    const card = await render('aura');
    assert.ok(card.description.includes(store.emoji('g', 'u')));
    assert.ok(card.fields.find(field => field.name === 'Всего').value.includes('45'));
    assert.ok(card.fields.find(field => field.name === 'Ник на сервере').value.includes('Участие включено'));
    assert.deepEqual(described, [['g', 'u']]);
    const history = card.fields.find(field => field.name === 'Последние страницы').value;
    assert.ok(history.includes('**-5**'));
    assert.ok(!history.includes('+-'));
    const top = await render('top');
    assert.ok(top.description.includes(store.emoji('g', 'u')));
    assert.ok(top.description.includes('45'));
  } finally { store.close(); }
});
