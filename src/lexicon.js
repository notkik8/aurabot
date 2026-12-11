import { readFileSync } from 'node:fs';

export const FAMILY_NAMES = {
  numeric: 'Числовой культ', sound: 'Звуковые заклинания', food: 'Мемная кухня',
  squad: 'Братский вайб', italian: 'Итальянский брейнрот',
  classic: 'Классика распада', creatures: 'Мемный зоопарк',
};

export function normalize(text) {
  return String(text).normalize('NFKC').toLowerCase().replaceAll('ё', 'е')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/\s+/g, ' ');
}

export function loadLexicon(path = new URL('../config/memes.json', import.meta.url)) {
  const memes = JSON.parse(readFileSync(path, 'utf8'));
  const ids = new Set();
  const aliases = new Set();
  if (!Array.isArray(memes) || !memes.length) throw new Error('Словарь мемов пуст.');
  for (const meme of memes) {
    if (!/^[a-z0-9-]+$/.test(meme.id) || ids.has(meme.id)
      || !FAMILY_NAMES[meme.family] || !meme.label
      || !Number.isInteger(meme.points) || meme.points < 1 || meme.points > 15
      || !Array.isArray(meme.aliases) || !meme.aliases.length) {
      throw new Error(`Некорректный мем: ${meme.id}`);
    }
    ids.add(meme.id);
    for (const alias of meme.aliases) {
      const value = normalize(alias);
      if (!value || aliases.has(value)) throw new Error(`Повтор или пустой алиас: ${alias}`);
      aliases.add(value);
    }
  }
  return memes;
}

export function matchMemes(text, memes) {
  const normalized = normalize(text);
  const padded = ` ${normalized} `;
  return memes.filter(meme => meme.aliases.some(alias => padded.includes(` ${normalize(alias)} `)));
}
