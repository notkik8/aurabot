import test from 'node:test';
import assert from 'node:assert/strict';
import { handleCommand } from '../src/commands.js';
import { Store } from '../src/store.js';
import { loadLexicon } from '../src/lexicon.js';

test('privacy commands queue nickname updates and pass the original name before deleting all user data', async () => {
  const store = new Store(':memory:');
  const requests = [];
  const context = { store, voice: { revoke() {} }, memes: loadLexicon(),
    settings: { guildId: 'g', timeZone: 'Europe/Moscow' },
    nicknames: { request: (...args) => requests.push(args), hint: () => 'Аура появится в нике.' },
  };
  async function command(action) {
    let response;
    await handleCommand({ isChatInputCommand: () => true, inGuild: () => true,
      guildId: 'g', user: { id: 'u' }, guild: { members: { fetch: async () => ({ id: 'u' }) } },
      commandName: 'privacy', options: { getString: () => action },
      deferReply: async () => {}, editReply: async value => { response = value; },
    }, context);
    return response;
  }
  try {
    assert.ok((await command('on')).includes('Аура появится в нике'));
    assert.equal(store.profile('g', 'u').consent, 1);
    store.saveNickname('g', 'u', { original_nickname: 'Катя', last_nickname: 'Катя | 0 ✦' });
    await command('off');
    assert.equal(store.profile('g', 'u').consent, 0);
    assert.equal(requests.at(-1)[2].snapshot.original_nickname, 'Катя');
    await command('delete');
    assert.equal(store.nickname('g', 'u'), null);
    assert.equal(store.profile('g', 'u').consent, 0);
    assert.equal(requests.at(-1)[2].snapshot.original_nickname, 'Катя');
  } finally { store.close(); }
});
