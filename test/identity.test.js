import test from 'node:test';
import assert from 'node:assert/strict';
import { PERSONAL_EMOJIS, chooseEmoji } from '../src/identity.js';
import { Store } from '../src/store.js';

test('every participant has a stable, unique emoji; exhausted singles become unique pairs', () => {
  const store = new Store(':memory:');
  try {
    const symbols = [];
    for (let index = 0; index < PERSONAL_EMOJIS.length + 10; index += 1) {
      const id = `user-${index}`;
      store.setConsent('g', id, true);
      const symbol = store.profile('g', id).emoji;
      assert.equal(store.ensureEmoji('g', id), symbol);
      symbols.push(symbol);
    }
    assert.equal(new Set(symbols).size, symbols.length);
    assert.equal(symbols.slice(0, PERSONAL_EMOJIS.length).every(symbol => PERSONAL_EMOJIS.includes(symbol)), true);
    assert.equal(symbols.slice(PERSONAL_EMOJIS.length).some(symbol => PERSONAL_EMOJIS.includes(symbol)), false);
    const first = symbols[0];
    store.setConsent('g', 'user-0', false); store.setConsent('g', 'user-0', true);
    assert.equal(store.emoji('g', 'user-0'), first);
    store.deleteUser('g', 'user-0');
    assert.equal(store.emoji('g', 'user-0'), null);
    assert.equal(store.emoji('g', 'user-1'), symbols[1]);
    store.setConsent('another-guild', 'user-1', true);
    assert.ok(store.emoji('another-guild', 'user-1'));
  } finally { store.close(); }
});

test('initial emoji selection is deterministic and symbol pool has no duplicates', () => {
  assert.equal(new Set(PERSONAL_EMOJIS).size, PERSONAL_EMOJIS.length);
  assert.equal(chooseEmoji('g', 'u', new Set()), chooseEmoji('g', 'u', new Set()));
});
