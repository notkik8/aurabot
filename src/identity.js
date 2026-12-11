import { createHash } from 'node:crypto';

export const PERSONAL_EMOJIS = Object.freeze([
  '🐺', '🦊', '🐯', '🦁', '🐼', '🐨', '🐸', '🦉', '🐙', '🦈', '🐲', '🦄',
  '🦅', '🦇', '🦋', '🐝', '🦀', '🐢', '🦎', '🦜', '🦚', '🦩', '🐬', '🐘',
  '🦒', '🦘', '🦥', '🦦', '🦔', '🐧', '🦆', '🦌', '🐎', '🦙', '🐈', '🐊',
  '🔥', '⚡', '🌀', '🌈', '☄️', '⭐', '🌙', '🪐', '💎', '🧿', '🎭', '👑',
  '🗿', '👻', '👾', '🤖', '🎃', '🍀', '🌵', '🍄', '🌶️', '🍕', '🍔', '🌮',
  '🍜', '🍙', '🍉', '🍒', '🍋', '🍇', '🧋', '☕', '🧊', '🛸', '🚀', '🧬',
  '🧪', '⚔️', '🛡️', '🪄', '🎲', '🎯', '🎸', '🥁', '🏮', '🎏', '🧸', '🎮',
]);

function sequence(index) {
  const result = [];
  do {
    result.unshift(PERSONAL_EMOJIS[index % PERSONAL_EMOJIS.length]);
    index = Math.floor(index / PERSONAL_EMOJIS.length) - 1;
  } while (index >= 0);
  return result.join('');
}

export function chooseEmoji(guildId, userId, used) {
  const offset = createHash('sha256').update(`${guildId}:${userId}`).digest().readUInt32BE() % PERSONAL_EMOJIS.length;
  for (let attempt = 0; ; attempt += 1) {
    // Exhaust single symbols before assigning unique pairs, then longer sequences.
    const candidate = attempt < PERSONAL_EMOJIS.length
      ? PERSONAL_EMOJIS[(offset + attempt) % PERSONAL_EMOJIS.length] : sequence(attempt);
    if (!used.has(candidate)) return candidate;
  }
}
