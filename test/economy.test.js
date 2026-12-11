import test from 'node:test';
import assert from 'node:assert/strict';
import { dailyQuests, dayKey, emptyDay, rankFor, RULES, scoreUtterance } from '../src/economy.js';
import { loadLexicon, matchMemes } from '../src/lexicon.js';

const memes = loadLexicon();
const at = Date.parse('2026-12-10T12:00:00Z');
const meme = id => memes.find(entry => entry.id === id);
const score = (overrides = {}) => scoreUtterance({
  state: emptyDay('2026-12-10'), matches: [meme('panther')], text: 'пантера',
  at, guildId: 'g', userId: 'u', quests: [], ...overrides,
});

test('whole words, Russian punctuation and aliases; no substring farming', () => {
  assert.deepEqual(matchMemes('Брат, ПАНТЕРА! Ёлки, six-seven.', memes).map(m => m.id), ['six-seven', 'panther']);
  assert.equal(matchMemes('пантеровый 167 чиназесик', memes).length, 0);
  assert.deepEqual(matchMemes('чивавчичи, чевапчичи', memes).map(m => m.id), ['chivapchichi']);
  assert.equal(matchMemes('скибиди скибиди скибиди', memes).length, 1);
});

test('novelty, global cooldown, meme cooldown, diminishing returns and exhaustion', () => {
  const first = score();
  assert.equal(first.points, 8);
  assert.equal(score({ state: first.state, at: at + 10_000, matches: [meme('chinazes')] }).reason, 'cooldown');
  assert.equal(score({ state: first.state, at: at + 30_000 }).reason, 'repeat');
  const second = score({ state: first.state, at: at + RULES.memeCooldownMs });
  assert.equal(second.points, 2);
  const third = score({ state: second.state, at: at + 2 * RULES.memeCooldownMs });
  assert.equal(third.points, 1);
  assert.equal(score({ state: third.state, at: at + 3 * RULES.memeCooldownMs }).points, 0);
  assert.equal(first.state.hits.panther, 1, 'input state is not mutated');
});

test('silence and unrelated conversation grant zero aura', () => {
  assert.equal(score({ matches: [], text: 'ну что пойдем играть' }).points, 0);
});

test('three families trigger combo, three variants of one family do not', () => {
  const diverse = score({ matches: [meme('panther'), meme('skibidi'), meme('chivapchichi')] });
  assert.ok(diverse.reasons.some(reason => reason.includes('Комбо')));
  assert.deepEqual(diverse.state.combo, []);
  const same = score({ matches: [meme('tralalero'), meme('bombardiro'), meme('ballerina')] });
  assert.ok(!same.reasons.some(reason => reason.includes('Комбо')));
});

test('combo expires and does not reward an arbitrarily long conversation', () => {
  const first = score();
  const second = score({ state: first.state, at: at + 60_000, matches: [meme('skibidi')] });
  const third = score({ state: second.state, at: at + 250_000, matches: [meme('chivapchichi')] });
  assert.ok(!third.reasons.some(reason => reason.includes('Комбо')));
});

test('relay requires another speaker, matching family and the time window; max three per day', () => {
  const previous = { guildId: 'g', userId: 'other', at: at - 5_000, families: ['squad'] };
  assert.equal(score({ previous }).points, score().points + 8);
  assert.equal(score({ previous: { ...previous, userId: 'u' } }).points, score().points);
  assert.equal(score({ previous: { ...previous, guildId: 'elsewhere' } }).points, score().points);
  assert.equal(score({ previous: { ...previous, at: at - 21_000 } }).points, score().points);
  assert.equal(score({ previous: { ...previous, at: at + 1 } }).points, score().points);
  const state = emptyDay('2026-12-10'); state.relayCount = 3;
  assert.equal(score({ state, previous }).points, score().points);
});

test('quests are deterministic, completed only once and reset with a new day', () => {
  const quests = dailyQuests('g', '2026-12-10', memes);
  assert.deepEqual(quests, dailyQuests('g', '2026-12-10', memes));
  const first = score({ matches: [meme(quests[2].memeId)], quests });
  assert.ok(first.state.quests.includes('daily'));
  const second = score({ matches: [meme(quests[2].memeId)], quests, state: first.state,
    at: at + RULES.memeCooldownMs });
  assert.ok(!second.reasons.some(reason => reason.includes('Задание')));
  assert.deepEqual(emptyDay('2026-12-11').quests, []);
});

test('daily and utterance caps apply to bonuses and quest rewards together', () => {
  const state = emptyDay('2026-12-10'); state.points = 298;
  const final = score({ state });
  assert.equal(final.points, 2);
  assert.equal(final.state.points, 300);
  assert.equal(score({ state: final.state, at: at + 30_000 }).reason, 'daily-cap');
  const nearQuests = emptyDay('2026-12-10');
  nearQuests.hits = { skibidi: 1, labubu: 1, tralalero: 1, cheremsha: 1 };
  nearQuests.families = ['classic', 'creatures'];
  const huge = score({ state: nearQuests, matches: [meme('panther'), meme('bombardiro'), meme('six-seven')],
    quests: [{ id: 'discovery', reward: 25, label: 'test' }, { id: 'variety', reward: 20, label: 'test' }] });
  assert.equal(huge.points, 60);
  assert.equal(huge.accepted.length, 3);
});

test('repeated copies in an input cannot multiply the reward', () => {
  assert.equal(score({ matches: Array(10).fill(meme('panther')) }).points, score().points);
});

test('daily boundaries follow Moscow rather than the execution host timezone', () => {
  assert.equal(dayKey(Date.parse('2026-12-10T20:59:59Z')), '2026-12-10');
  assert.equal(dayKey(Date.parse('2026-12-10T21:00:00Z')), '2026-12-11');
  assert.equal(rankFor(400).name, 'Пантера района');
  assert.equal(rankFor(6000).next, null);
});
