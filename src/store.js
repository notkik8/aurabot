import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { emptyDay, scoreUtterance } from './economy.js';
import { chooseEmoji } from './identity.js';

export class Store {
  constructor(path) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS profiles (
        guild_id TEXT NOT NULL, user_id TEXT NOT NULL, consent INTEGER NOT NULL DEFAULT 0,
        total INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(guild_id,user_id));
      CREATE TABLE IF NOT EXISTS days (
        guild_id TEXT NOT NULL, user_id TEXT NOT NULL, date TEXT NOT NULL, state TEXT NOT NULL,
        PRIMARY KEY(guild_id,user_id,date));
      CREATE TABLE IF NOT EXISTS ledger (
        id INTEGER PRIMARY KEY, guild_id TEXT NOT NULL, user_id TEXT NOT NULL,
        points INTEGER NOT NULL, reasons TEXT NOT NULL, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS nicknames (
        guild_id TEXT NOT NULL, user_id TEXT NOT NULL, original_nickname TEXT,
        last_nickname TEXT, pending_nickname TEXT, PRIMARY KEY(guild_id,user_id));
      CREATE TABLE IF NOT EXISTS identities (
        guild_id TEXT NOT NULL, user_id TEXT NOT NULL, emoji TEXT NOT NULL,
        PRIMARY KEY(guild_id,user_id), UNIQUE(guild_id,emoji));
      CREATE INDEX IF NOT EXISTS ledger_guild_time ON ledger(guild_id,at);
      CREATE INDEX IF NOT EXISTS ledger_user_time ON ledger(guild_id,user_id,at);`);
    for (const row of this.db.prepare('SELECT guild_id,user_id FROM profiles WHERE consent=1').all()) {
      this.ensureEmoji(row.guild_id, row.user_id);
    }
  }

  profile(guildId, userId) {
    return this.db.prepare(`SELECT profiles.*,identities.emoji FROM profiles LEFT JOIN identities
      USING(guild_id,user_id) WHERE guild_id=? AND user_id=?`).get(guildId, userId)
      ?? { consent: 0, total: 0, emoji: null };
  }

  setConsent(guildId, userId, enabled) {
    this.db.prepare(`INSERT INTO profiles(guild_id,user_id,consent) VALUES(?,?,?)
      ON CONFLICT(guild_id,user_id) DO UPDATE SET consent=excluded.consent`)
      .run(guildId, userId, Number(enabled));
    if (enabled) this.ensureEmoji(guildId, userId);
  }

  emoji(guildId, userId) {
    return this.db.prepare('SELECT emoji FROM identities WHERE guild_id=? AND user_id=?').get(guildId, userId)?.emoji ?? null;
  }

  ensureEmoji(guildId, userId) {
    const existing = this.emoji(guildId, userId);
    if (existing) return existing;
    const used = new Set(this.db.prepare('SELECT emoji FROM identities WHERE guild_id=?').all(guildId).map(row => row.emoji));
    const emoji = chooseEmoji(guildId, userId, used);
    this.db.prepare('INSERT INTO identities VALUES(?,?,?)').run(guildId, userId, emoji);
    return emoji;
  }

  nickname(guildId, userId) {
    return this.db.prepare('SELECT * FROM nicknames WHERE guild_id=? AND user_id=?').get(guildId, userId) ?? null;
  }

  saveNickname(guildId, userId, row) {
    this.db.prepare(`INSERT INTO nicknames VALUES(?,?,?,?,?) ON CONFLICT(guild_id,user_id)
      DO UPDATE SET original_nickname=excluded.original_nickname,
        last_nickname=excluded.last_nickname,pending_nickname=excluded.pending_nickname`)
      .run(guildId, userId, row.original_nickname, row.last_nickname, row.pending_nickname ?? null);
  }

  clearNickname(guildId, userId) {
    this.db.prepare('DELETE FROM nicknames WHERE guild_id=? AND user_id=?').run(guildId, userId);
  }

  nicknameUsers(guildId) {
    return this.db.prepare(`SELECT user_id FROM profiles WHERE guild_id=? AND consent=1
      UNION SELECT user_id FROM nicknames WHERE guild_id=?`).all(guildId, guildId).map(row => row.user_id);
  }

  day(guildId, userId, date) {
    const row = this.db.prepare('SELECT state FROM days WHERE guild_id=? AND user_id=? AND date=?')
      .get(guildId, userId, date);
    return row ? JSON.parse(row.state) : emptyDay(date);
  }

  award(input) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const profile = this.profile(input.guildId, input.userId);
      if (!profile.consent) {
        this.db.exec('COMMIT');
        return { points: 0, reason: 'no-consent' };
      }
      const state = this.day(input.guildId, input.userId, input.date);
      const result = scoreUtterance({ ...input, state, total: profile.total });
      if (result.stateChanged) {
        this.db.prepare(`INSERT INTO days VALUES(?,?,?,?) ON CONFLICT(guild_id,user_id,date)
          DO UPDATE SET state=excluded.state`).run(input.guildId, input.userId, input.date, JSON.stringify(result.state));
      }
      if (result.points !== 0) {
        this.db.prepare('UPDATE profiles SET total=MAX(0,total+?) WHERE guild_id=? AND user_id=?')
          .run(result.points, input.guildId, input.userId);
        this.db.prepare('INSERT INTO ledger(guild_id,user_id,points,reasons,at) VALUES(?,?,?,?,?)')
          .run(input.guildId, input.userId, result.points, JSON.stringify(result.reasons), input.at);
      }
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  top(guildId, since = null, limit = 10) {
    return since === null
      ? this.db.prepare(`SELECT profiles.user_id,identities.emoji,total AS points FROM profiles LEFT JOIN identities
          USING(guild_id,user_id) WHERE guild_id=? AND total>0 ORDER BY total DESC,user_id LIMIT ?`).all(guildId, limit)
      : this.db.prepare(`SELECT ledger.user_id,identities.emoji,SUM(points) AS points FROM ledger LEFT JOIN identities
          USING(guild_id,user_id) WHERE guild_id=? AND at>=?
          GROUP BY ledger.user_id,identities.emoji ORDER BY points DESC,ledger.user_id LIMIT ?`).all(guildId, since, limit);
  }

  history(guildId, userId, limit = 5) {
    return this.db.prepare(`SELECT points,reasons,at FROM ledger WHERE guild_id=? AND user_id=?
      ORDER BY at DESC,id DESC LIMIT ?`).all(guildId, userId, limit)
      .map(row => ({ ...row, reasons: JSON.parse(row.reasons) }));
  }

  deleteUser(guildId, userId) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const table of ['profiles', 'days', 'ledger', 'nicknames', 'identities']) {
        this.db.prepare(`DELETE FROM ${table} WHERE guild_id=? AND user_id=?`).run(guildId, userId);
      }
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  prune(now = Date.now()) {
    const cutoff = now - 90 * 86_400_000;
    this.db.prepare('DELETE FROM ledger WHERE at<?').run(cutoff);
    this.db.prepare('DELETE FROM days WHERE date<?').run(new Date(cutoff).toISOString().slice(0, 10));
  }

  backup(path) { this.db.prepare('VACUUM INTO ?').run(path); }
  close() { this.db.close(); }
}
