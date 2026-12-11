import { PermissionFlagsBits } from 'discord.js';

const EDIT_INTERVAL_MS = 30_000;
const RETRY_INTERVAL_MS = 5 * 60_000;
const segmenter = new Intl.Segmenter('ru', { granularity: 'grapheme' });

export function auraNickname(name, total, emoji = '✦') {
  const suffix = ` | ${Math.max(0, Math.trunc(total))} ${emoji}`;
  let base = '';
  // Conservative UTF-16 budget also preserves complete emoji and combining marks.
  for (const { segment } of segmenter.segment(name || 'Участник')) {
    if (base.length + segment.length + suffix.length > 32) break;
    base += segment;
  }
  return `${base.trimEnd()}${suffix}`;
}

export class NicknameManager {
  constructor({ client, store, guildId, now = Date.now, logger = console.warn, autoStart = true }) {
    Object.assign(this, { client, store, guildId, now, logger });
    this.pending = new Map();
    this.lastEditAt = new Map();
    this.retryAt = new Map();
    this.current = null;
    this.closed = false;
    this.stats = { updated: 0, failed: 0, lastIssue: null };
    this.lastWarningAt = null;
    if (autoStart) {
      this.timer = setInterval(() => { void this.flushOne(); }, 2000);
      this.rescanTimer = setInterval(() => this.queueAll(), RETRY_INTERVAL_MS);
      this.timer.unref(); this.rescanTimer.unref();
    }
  }

  get size() { return this.pending.size + Number(this.current !== null); }

  request(guildId, userId, { snapshot = null, force = false } = {}) {
    if (this.closed || guildId !== this.guildId) return;
    const key = `${guildId}:${userId}`;
    if (force) this.retryAt.delete(key);
    if (this.current?.key === key) {
      this.current.again = true;
      this.current.snapshot ??= snapshot;
      return;
    }
    const job = this.pending.get(key) ?? { key, guildId, userId, snapshot };
    job.snapshot ??= snapshot;
    this.pending.set(key, job);
  }

  queueAll() {
    if (this.closed || !this.client.isReady()) return;
    for (const userId of this.store.nicknameUsers(this.guildId)) this.request(this.guildId, userId);
  }

  hint(member) {
    if (member.id === member.guild.ownerId) {
      return 'Discord не разрешает боту менять ник владельца сервера. Твоя аура доступна через /aura.';
    }
    if (!member.guild.members.me?.permissions.has(PermissionFlagsBits.ManageNicknames)) {
      return 'Для ауры в нике выдай роли бота право «Управлять никнеймами».';
    }
    if (!member.manageable) return 'Для ауры в нике подними роль бота выше самой высокой роли участника.';
    return 'Аура появится в нике автоматически. Изменения объединяются, обновление — примерно раз в 30 секунд.';
  }

  async flushOne() {
    if (this.closed || this.current) return;
    const now = this.now();
    const job = [...this.pending.values()].find(entry => now >= (this.retryAt.get(entry.key) ?? 0)
      && (!this.lastEditAt.has(entry.key) || now - this.lastEditAt.get(entry.key) >= EDIT_INTERVAL_MS));
    if (!job) return;
    this.pending.delete(job.key);
    this.current = job;
    job.again = false;
    try {
      await this.sync(job);
    } catch (error) {
      if (!this.closed) {
        if (error.code === 10007) this.store.clearNickname(job.guildId, job.userId);
        else {
          this.issue(error.code === 50013 ? 'Discord отказал в смене ника. Проверь право «Управлять никнеймами» и высоту роли бота.'
            : 'Не удалось обновить ник. Проверь сеть, право «Управлять никнеймами» и роли.');
          this.retry(job);
        }
      }
    } finally {
      this.current = null;
      if (!this.closed && job.again) this.request(job.guildId, job.userId, { snapshot: job.snapshot });
      if (!this.closed && !this.store.profile(job.guildId, job.userId).consent
        && !this.store.nickname(job.guildId, job.userId) && !this.pending.has(job.key)) {
        this.lastEditAt.delete(job.key); this.retryAt.delete(job.key);
      }
    }
  }

  retry(job) {
    // Deleted profiles are never recreated just to retry a nickname restoration.
    if (this.store.profile(job.guildId, job.userId).consent || this.store.nickname(job.guildId, job.userId)) {
      this.retryAt.set(job.key, this.now() + RETRY_INTERVAL_MS);
      job.again = true;
    }
  }

  issue(message) {
    this.stats.failed += 1;
    this.stats.lastIssue = message;
    if (this.lastWarningAt === null || this.now() - this.lastWarningAt >= RETRY_INTERVAL_MS) {
      this.lastWarningAt = this.now();
      this.logger(`Ники ауры: ${message}`);
    }
  }

  async sync(job) {
    const { guildId, userId } = job;
    const guild = this.client.guilds.cache.get(guildId);
    if (!guild) return;
    if (!this.store.profile(guildId, userId).consent && !this.store.nickname(guildId, userId) && !job.snapshot) return;
    // Force a REST read: no privileged member intent is needed, and manual edits are respected.
    const member = await guild.members.fetch({ user: userId, force: true });
    if (this.closed || member.user.bot) return;
    if (!guild.members.me) await guild.members.fetchMe();
    if (this.closed) return;

    const profile = this.store.profile(guildId, userId);
    const active = Boolean(profile.consent);
    let row = this.store.nickname(guildId, userId) ?? job.snapshot;
    if (!active && !row) return;
    const ours = row && (member.nickname === row.last_nickname
      || row.pending_nickname !== null && member.nickname === row.pending_nickname);
    if (!active && !ours) {
      // Someone has already chosen a new nickname; don't overwrite it while opting out.
      this.store.clearNickname(guildId, userId);
      return;
    }
    if (active && (!row || !ours)) {
      row = { original_nickname: member.nickname, last_nickname: member.nickname, pending_nickname: null };
    }
    const target = active ? auraNickname(row.original_nickname ?? member.user.globalName ?? member.user.username,
      profile.total, profile.emoji ?? this.store.ensureEmoji(guildId, userId))
      : row.original_nickname;
    job.snapshot = row;
    if (member.nickname === target) {
      if (active) this.store.saveNickname(guildId, userId, { ...row, last_nickname: target, pending_nickname: null });
      else this.store.clearNickname(guildId, userId);
      this.retryAt.delete(job.key);
      return;
    }
    if (member.id === guild.ownerId || !guild.members.me.permissions.has(PermissionFlagsBits.ManageNicknames)
      || !member.manageable) {
      this.issue(this.hint(member));
      this.retry(job);
      return;
    }

    // Persist the planned edit before the API call so a crash cannot lose the original name.
    row = { ...row, pending_nickname: target };
    job.snapshot = row;
    if (active || this.store.nickname(guildId, userId)) this.store.saveNickname(guildId, userId, row);
    this.lastEditAt.set(job.key, this.now());
    await member.setNickname(target, active ? 'AuraBot: обновление общей ауры' : 'AuraBot: восстановление ника');
    if (this.closed) return;
    this.stats.updated += 1;
    this.retryAt.delete(job.key);
    job.snapshot = { ...row, last_nickname: target, pending_nickname: null };
    const stillActive = Boolean(this.store.profile(guildId, userId).consent);
    if (!active && !stillActive) this.store.clearNickname(guildId, userId);
    else if (stillActive || this.store.nickname(guildId, userId)) this.store.saveNickname(guildId, userId, job.snapshot);
    if (stillActive !== active) job.again = true;
  }

  close() {
    this.closed = true;
    clearInterval(this.timer); clearInterval(this.rescanTimer);
    this.pending.clear(); this.lastEditAt.clear(); this.retryAt.clear();
  }
}
