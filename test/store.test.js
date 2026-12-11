import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, unlinkSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.js';
import { loadLexicon } from '../src/lexicon.js';

const input = { guildId: 'g', userId: 'u', date: '2026-12-10',
  at: Date.parse('2026-12-10T12:00:00Z'), text: 'пантера',
  matches: [loadLexicon().find(meme => meme.id === 'panther')], quests: [] };

test('opt-in required; isolated guilds; no raw text in storage; delete removes all scores', () => {
  const store = new Store(':memory:');
  try {
    assert.equal(store.award(input).reason, 'no-consent');
    assert.equal(store.top('g').length, 0);
    store.setConsent('g', 'u', true);
    const award = store.award({ ...input, text: 'SECRET PRIVATE TRANSCRIPT' });
    assert.equal(store.profile('g', 'u').total, award.points);
    assert.equal(store.top('other').length, 0);
    assert.equal(store.award({ ...input, guildId: 'other' }).reason, 'no-consent');
    const dump = JSON.stringify([
      ...store.db.prepare('SELECT * FROM profiles').all(), ...store.db.prepare('SELECT * FROM days').all(),
      ...store.db.prepare('SELECT * FROM ledger').all(),
    ]);
    assert.ok(!dump.includes('SECRET'));
    store.setConsent('g', 'u', false);
    assert.equal(store.award({ ...input, at: input.at + 700_000 }).reason, 'no-consent');
    assert.equal(store.profile('g', 'u').total, award.points);
    store.saveNickname('g', 'u', { original_nickname: null, last_nickname: 'Катя | 8 ✦' });
    store.deleteUser('g', 'u');
    assert.equal(store.profile('g', 'u').consent, 0);
    assert.equal(store.top('g').length, 0);
    assert.equal(store.history('g', 'u').length, 0);
    assert.equal(store.day('g', 'u', input.date).points, 0);
    assert.equal(store.nickname('g', 'u'), null);
  } finally { store.close(); }
});

test('failed ledger write rolls back total and daily counters in the same transaction', () => {
  const store = new Store(':memory:');
  try {
    store.setConsent('g', 'u', true);
    store.db.exec(`CREATE TRIGGER block_ledger BEFORE INSERT ON ledger BEGIN SELECT RAISE(ABORT,'test'); END;`);
    assert.throws(() => store.award(input), /test/);
    assert.equal(store.profile('g', 'u').total, 0);
    assert.equal(store.day('g', 'u', input.date).points, 0);
  } finally { store.close(); }
});

test('restart and SQLite backup preserve balances and anti-farming counters', () => {
  const directory = mkdtempSync(join(tmpdir(), 'aurabot-test-'));
  const path = join(directory, 'aura.sqlite');
  let store = new Store(path);
  try {
    store.setConsent('g', 'u', true);
    store.award(input);
    const emoji = store.emoji('g', 'u');
    store.saveNickname('g', 'u', { original_nickname: 'Катя', last_nickname: 'Катя | 8 ✦', pending_nickname: 'Катя | 10 ✦' });
    store.backup(join(directory, 'backup.sqlite'));
    store.close(); store = new Store(path);
    assert.equal(store.profile('g', 'u').total, 8);
    assert.equal(store.emoji('g', 'u'), emoji);
    assert.equal(store.nickname('g', 'u').original_nickname, 'Катя');
    assert.equal(store.nickname('g', 'u').pending_nickname, 'Катя | 10 ✦');
    assert.equal(store.award({ ...input, at: input.at + 30_000 }).reason, 'repeat');
    assert.equal(store.top('g', input.at - 1)[0].points, 8);
    assert.equal(store.top('g', input.at + 1).length, 0);
    const backup = new Store(join(directory, 'backup.sqlite'));
    try {
      assert.equal(backup.profile('g', 'u').total, 8);
      assert.equal(backup.emoji('g', 'u'), emoji);
    } finally { backup.close(); }
    store.prune(input.at + 91 * 86_400_000);
    assert.equal(store.history('g', 'u').length, 0);
    assert.equal(store.profile('g', 'u').total, 8);
  } finally {
    store.close();
    // Delete only files in this exact, freshly generated test directory; no recursive deletion.
    for (const name of readdirSync(directory)) unlinkSync(join(directory, name));
    rmdirSync(directory);
  }
});
