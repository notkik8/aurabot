export function integerEnv(env, key, fallback, min, max) {
  const raw = env[key];
  const value = raw === undefined || raw === '' ? fallback : Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${key} должен быть целым числом от ${min} до ${max}.`);
  }
  return value;
}

export function config(env = process.env) {
  const token = env.DISCORD_TOKEN?.trim();
  const clientId = env.DISCORD_CLIENT_ID?.trim();
  const guildId = env.DISCORD_GUILD_ID?.trim();
  if (!token || !/^\d{17,22}$/.test(clientId ?? '') || !/^\d{17,22}$/.test(guildId ?? '')) {
    throw new Error('Заполни DISCORD_TOKEN, DISCORD_CLIENT_ID и DISCORD_GUILD_ID в .env (см. README).');
  }
  const sttUrl = env.STT_URL || 'http://127.0.0.1:8000';
  if (!['http:', 'https:'].includes(new URL(sttUrl).protocol)) throw new Error('STT_URL должен быть HTTP(S) URL.');
  const timeZone = env.TZ || 'Europe/Moscow';
  new Intl.DateTimeFormat('ru', { timeZone });
  return { token, clientId, guildId, sttUrl, timeZone,
    sttSecret: env.STT_SHARED_SECRET || '', dbPath: env.DB_PATH || './data/aura.sqlite',
    dailyCap: integerEnv(env, 'DAILY_AURA_CAP', 300, 60, 10_000),
    idleMinutes: integerEnv(env, 'IDLE_DISCONNECT_MINUTES', 5, 1, 120) };
}
