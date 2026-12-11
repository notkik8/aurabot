import { createHash } from 'node:crypto';
import { normalize } from './lexicon.js';

export const RULES = Object.freeze({
  utteranceCooldownMs: 20_000, memeCooldownMs: 600_000, comboWindowMs: 180_000,
  relayWindowMs: 20_000, relayDailyLimit: 3, maxMemesPerUtterance: 3,
  maxPerUtterance: 60,
});

const DAY_FORMATS = new Map();
export function dayKey(time = Date.now(), timeZone = 'Europe/Moscow') {
  if (!DAY_FORMATS.has(timeZone)) DAY_FORMATS.set(timeZone, new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
  }));
  const parts = DAY_FORMATS.get(timeZone).formatToParts(new Date(time));
  const get = name => parts.find(part => part.type === name).value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

export function emptyDay(date) {
  return { date, points: 0, hits: {}, families: [], combo: [], quests: [],
    relayCount: 0, lastAwardAt: 0, lastMemeAt: {} };
}

export function dailyQuests(guildId, date, memes) {
  const ordered = [...memes].sort((a, b) => {
    const hash = id => createHash('sha256').update(`${guildId}:${date}:${id}`).digest('hex');
    return hash(a.id).localeCompare(hash(b.id));
  });
  return [
    { id: 'discovery', label: 'Коллекционер', description: 'Открой 5 разных мемов за день', reward: 25 },
    { id: 'variety', label: 'Мультивселенная', description: 'Собери 3 разные категории за день', reward: 20 },
    { id: 'daily', label: 'Мем дня', description: `Произнеси «${ordered[0].label}»`, reward: 15, memeId: ordered[0].id },
  ];
}

// Pure scoring: no Discord, no network, no raw text in the returned state.
export function scoreUtterance({ state, matches, text, at, guildId, userId,
  previous, quests, cap = 300 }) {
  const next = structuredClone(state);
  const no = reason => ({ points: 0, reasons: [], state: next, reason, accepted: [] });
  if (!matches.length) return no('no-match');
  if (next.points >= cap) return no('daily-cap');
  if (next.lastAwardAt && at - next.lastAwardAt < RULES.utteranceCooldownMs) return no('cooldown');

  const accepted = [...new Map(matches.map(meme => [meme.id, meme])).values()]
    .filter(meme => (next.hits[meme.id] ?? 0) < 3
      && (!next.lastMemeAt[meme.id] || at - next.lastMemeAt[meme.id] >= RULES.memeCooldownMs))
    .slice(0, RULES.maxMemesPerUtterance);
  if (!accepted.length) return no('repeat');

  const reasons = [];
  let points = 0;
  for (const meme of accepted) {
    const count = next.hits[meme.id] ?? 0;
    const base = Math.max(1, Math.round(meme.points * [1, 0.4, 0.15][count]));
    const novelty = count === 0 ? 3 : 0;
    points += base + novelty;
    reasons.push(`${meme.label}: +${base}${novelty ? ' и +3 за открытие' : ''}`);
    next.hits[meme.id] = count + 1;
    next.lastMemeAt[meme.id] = at;
    if (!next.families.includes(meme.family)) next.families.push(meme.family);
  }

  next.combo = next.combo.filter(entry => at >= entry.at && at - entry.at <= RULES.comboWindowMs);
  for (const meme of accepted) {
    if (!next.combo.some(entry => entry.family === meme.family)) next.combo.push({ family: meme.family, at });
  }
  if (next.combo.length >= 3) {
    points += 12;
    reasons.push('Комбо трёх категорий: +12');
    next.combo = [];
  }

  // Relay rewards only the responder; one user's monologue cannot trigger it.
  if (previous && previous.userId !== userId && previous.guildId === guildId
    && at >= previous.at && at - previous.at <= RULES.relayWindowMs
    && next.relayCount < RULES.relayDailyLimit
    && accepted.some(meme => previous.families.includes(meme.family))) {
    points += 8;
    next.relayCount += 1;
    reasons.push('Подхват участника: +8');
  }

  // A small, objective phrase bonus; this does not claim to understand a joke.
  const words = normalize(text).split(' ').filter(Boolean);
  if (words.length >= 6 && new Set(words).size >= 5 && accepted.length <= 2) {
    points += 3;
    reasons.push('Мем внутри фразы: +3');
  }

  for (const quest of quests) {
    if (next.quests.includes(quest.id)) continue;
    const done = quest.id === 'discovery' ? Object.keys(next.hits).length >= 5
      : quest.id === 'variety' ? next.families.length >= 3
        : Boolean(next.hits[quest.memeId]);
    if (done) {
      points += quest.reward;
      next.quests.push(quest.id);
      reasons.push(`Задание «${quest.label}»: +${quest.reward}`);
    }
  }
  const awarded = Math.min(points, RULES.maxPerUtterance, cap - next.points);
  if (awarded < points) reasons.push(`С учётом лимитов начислено +${awarded} из ${points}`);
  next.points += awarded;
  next.lastAwardAt = at;
  return { points: awarded, reasons, state: next, accepted };
}

export function rankFor(total) {
  const ranks = [[0, 'NPC на прогреве'], [100, 'Локальный чиназес'], [400, 'Пантера района'],
    [1_000, 'Дилер брейнрота'], [2_500, 'Хранитель мультивселенной'], [6_000, 'Абсолютная аура']];
  const index = ranks.findLastIndex(([threshold]) => total >= threshold);
  return { name: ranks[Math.max(0, index)][1], next: ranks[index + 1]?.[0] ?? null };
}
