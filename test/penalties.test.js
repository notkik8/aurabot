import test from 'node:test';
import assert from 'node:assert/strict';
import { scoreUtterance, emptyDay, RULES } from '../src/economy.js';
import { analyzeMemeSpeech, loadLexicon } from '../src/lexicon.js';
import { Store } from '../src/store.js';

const memes = loadLexicon();
const panther = memes.find(meme => meme.id === 'panther');
const sigma = memes.find(meme => meme.id === 'sigma');
const at = Date.parse('2026-12-11T12:00:00Z');
const repeated = 'пантера пантера пантера пантера';
function score(overrides = {}) {
  return scoreUtterance({ state: emptyDay('2026-12-11'), total: 100, confidence: 0.95,
    guildId: 'g', userId: 'u', text: repeated, matches: [panther], quests: [], at, ...overrides });
}

test('repeat counter uses whole words and does not double-count overlapping aliases', () => {
  const result = analyzeMemeSpeech('сигма бой сигма бои sigma boy сигма', [sigma]);
  assert.equal(result.counts.sigma, 4);
  assert.equal(result.memeRatio, 1);
  assert.equal(analyzeMemeSpeech('пантеровый', [panther]).counts.panther, undefined);
});

test('four repetitions incur one fine and reset combo without charging ordinary speech', () => {
  const state = emptyDay('2026-12-11');
  state.combo = [{ family: 'classic', at }];
  const fine = score({ state });
  assert.equal(fine.points, -5);
  assert.equal(fine.state.points, 0, 'positive daily income remains independent');
  assert.equal(fine.state.penaltyPoints, 5);
  assert.deepEqual(fine.state.combo, []);
  assert.deepEqual(fine.accepted, []);
  assert.ok(fine.reasons[0].includes('Заезженная'));
  assert.ok(score({ text: 'Пантера', matches: [panther] }).points > 0);
  assert.equal(score({ text: 'обычный разговор', matches: [] }).points, 0);
  assert.ok(score({ confidence: 0.6 }).points > 0, 'low-confidence ASR cannot cause fines');
  assert.ok(score({ text: 'Он сказал пантера пантера пантера пантера а потом мы продолжили спокойно обсуждать игру' }).points > 0);
});

test('four blocked meme-only utterances within a minute trigger a spam fine, not the first three', () => {
  let state = score({ text: 'пантера' }).state;
  for (let index = 1; index <= 4; index += 1) {
    const result = score({ state, text: 'пантера', at: at + index * 10_000 });
    assert.equal(result.points, index === 4 ? -10 : 0);
    state = result.state;
  }
  const later = score({ state, at: at + 50_000 });
  assert.equal(later.points, 0, 'one fine at most per minute');
});

test('duplicate fragments, spaced out repeats, and natural conversation do not count as spam attempts', () => {
  const initial = score({ text: 'пантера' }).state;
  let state = initial;
  for (let index = 0; index < 10; index += 1) state = score({ state, text: 'пантера', at: at + 5000 }).state;
  assert.equal(state.antiFarm.attempts.length, 1);
  assert.equal(state.penaltyPoints, 0);
  for (let index = 1; index <= 5; index += 1) {
    const result = score({ state, text: 'пантера', at: at + index * 70_000 });
    assert.equal(result.points, 0);
    state = result.state;
  }
  for (let index = 1; index <= 5; index += 1) {
    const result = score({ state: initial, text: 'Я сказал пантера когда мы вчера вместе играли', at: at + index * 2000 });
    assert.equal(result.state.antiFarm.attempts.length, 0);
    assert.equal(result.points, 0);
  }
});

test('fines have a per-minute cooldown, daily ceiling and zero balance floor', () => {
  const first = score();
  assert.equal(score({ state: first.state, at: at + 30_000 }).points, 0);
  assert.equal(score({ state: first.state, at: at + 60_000 }).points, -5);
  assert.equal(score({ total: 3 }).points, -3);
  assert.equal(score({ total: 0 }).points, 0);
  const state = emptyDay('2026-12-11'); state.penaltyPoints = 38;
  const last = score({ state });
  assert.equal(last.points, -2);
  assert.equal(last.state.penaltyPoints, 40);
  assert.equal(score({ state: last.state, at: at + 120_000 }).points, 0);
});

test('paying fines never reopens the daily reward cap and legacy state remains usable', () => {
  const state = emptyDay('2026-12-11'); state.points = 300;
  delete state.antiFarm; delete state.penaltyPoints;
  const fine = score({ state });
  assert.equal(fine.points, -5);
  assert.equal(fine.state.points, 300);
  assert.equal(score({ state: fine.state, text: 'пантера', at: at + 70_000 }).reason, 'daily-cap');
  assert.equal(emptyDay('2026-12-12').penaltyPoints, 0);
});

test('SQLite persists blocked attempts, signed history, net top and the zero floor atomically', () => {
  const store = new Store(':memory:');
  const input = { guildId: 'g', userId: 'u', date: '2026-12-11', at, text: 'пантера',
    matches: [panther], confidence: 0.95, quests: [] };
  try {
    store.setConsent('g', 'u', true);
    assert.equal(store.award(input).points, 8);
    for (let index = 1; index <= 4; index += 1) {
      const fine = store.award({ ...input, at: at + index * 10_000 });
      assert.equal(fine.points, index === 4 ? -8 : 0);
    }
    assert.equal(store.profile('g', 'u').total, 0);
    assert.equal(store.day('g', 'u', input.date).points, 8);
    assert.equal(store.day('g', 'u', input.date).penaltyPoints, 8);
    assert.equal(store.history('g', 'u')[0].points, -8);
    assert.equal(store.top('g', at)[0].points, 0);
    assert.equal(store.top('g').length, 0);

    store.db.prepare('UPDATE profiles SET total=50 WHERE guild_id=? AND user_id=?').run('g', 'u');
    const before = store.day('g', 'u', input.date);
    store.db.exec(`CREATE TRIGGER block_fine BEFORE INSERT ON ledger WHEN NEW.points<0 BEGIN SELECT RAISE(ABORT,'fine failed'); END;`);
    assert.throws(() => store.award({ ...input, text: repeated, at: at + 2 * RULES.penaltyCooldownMs }), /fine failed/);
    assert.equal(store.profile('g', 'u').total, 50);
    assert.deepEqual(store.day('g', 'u', input.date), before);
    store.setConsent('g', 'u', false);
    assert.equal(store.award({ ...input, text: repeated, at: at + 300_000 }).reason, 'no-consent');
  } finally { store.close(); }
});
