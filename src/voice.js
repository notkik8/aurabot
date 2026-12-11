import { Writable } from 'node:stream';
import { pipeline } from 'node:stream';
import { ChannelType, PermissionFlagsBits } from 'discord.js';
import { joinVoiceChannel, entersState, VoiceConnectionStatus, EndBehaviorType } from '@discordjs/voice';
import prism from 'prism-media';
import { pcmToWav, rms } from './audio.js';
import { WorkQueue } from './queue.js';
import { dayKey, dailyQuests } from './economy.js';
import { matchMemes } from './lexicon.js';

const MAX_PCM = 48_000 * 2 * 2 * 12;
const MIN_PCM = 48_000 * 2 * 2 * 0.5;

export class VoiceManager {
  constructor({ client, store, speech, memes, settings, nicknames }) {
    Object.assign(this, { client, store, speech, memes, settings, nicknames });
    this.sessions = new Map();
    this.busy = new Set();
    this.metrics = { captured: 0, transcribed: 0, awarded: 0, penalized: 0, dropped: 0, failed: 0 };
    this.queue = new WorkQueue({ onError: () => { this.metrics.failed += 1; } });
    this.idleTimer = setInterval(() => this.checkIdle(), 30_000);
    this.idleTimer.unref();
  }

  async join(channel, output) {
    const guildId = channel.guild.id;
    if (this.busy.has(guildId)) throw new Error('Подключение уже выполняется. Подожди несколько секунд.');
    this.busy.add(guildId);
    try {
      if (channel.type !== ChannelType.GuildVoice) throw new Error('Нужен обычный голосовой канал, не трибуна.');
      const existing = this.sessions.get(guildId);
      if (existing) throw new Error('Я уже в голосовом канале. Сначала /leave.');
      const permissions = channel.permissionsFor(this.client.user);
      if (!permissions?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect])) {
        throw new Error('Мне нужны права «Просматривать канал» и «Подключаться» в этом голосовом канале.');
      }
      await this.speech.health();
      // Announce BEFORE subscribing; without a visible notice no audio is processed.
      await output.send({ content: `🔮 Книга ауры открывается в <#${channel.id}>. Микрофон бота выключен.\n`
        + 'Для участия каждый сам включает **/privacy on**. Только после этого его речь обрабатывается локально. '
        + 'Аудио и расшифровки не сохраняются. Аура и личный эмодзи отображаются в нике: **Ник | 250 🐺**. '
        + 'За повторный фарм действуют штрафы; правила — **/rules**. '
        + '**/privacy off** — остановить и восстановить ник, **/privacy delete** — удалить свою ауру. '
        + 'Правила: **/rules**, баланс: **/aura**.', allowedMentions: { parse: [] } });

      const connection = joinVoiceChannel({
        channelId: channel.id, guildId, adapterCreator: channel.guild.voiceAdapterCreator,
        selfDeaf: false, selfMute: true,
      });
      const session = { guildId, channelId: channel.id, output, connection, active: true,
        captures: new Map(), jobs: new Map(), epochs: new Map(), aborts: new Map(),
        previous: null, emptyAt: null, lastSpeechAt: null, lastAwardAt: null,
        lastWarningAt: 0, recovering: false };
      this.sessions.set(guildId, session);
      connection.on('error', () => this.noteFailure(session));
      connection.on(VoiceConnectionStatus.Disconnected, () => { void this.recover(session); });
      connection.on(VoiceConnectionStatus.Destroyed, () => this.dispose(session));
      connection.receiver.speaking.on('start', userId => this.capture(session, userId));
      try {
        await entersState(connection, VoiceConnectionStatus.Ready, 25_000);
        const selfVoice = channel.guild.members.me?.voice;
        if (selfVoice?.serverDeaf) throw new Error('Сними с бота серверное заглушение наушников: иначе я не слышу канал.');
      } catch (error) { this.stop(guildId); throw error; }
      return session;
    } finally { this.busy.delete(guildId); }
  }

  eligible(session, userId) {
    const guild = this.client.guilds.cache.get(session.guildId);
    const member = guild?.members.cache.get(userId);
    return session.active && session.connection.state.status === VoiceConnectionStatus.Ready
      && member && !member.user.bot && member.voice.channelId === session.channelId
      && Boolean(this.store.profile(session.guildId, userId).consent);
  }

  capture(session, userId) {
    if (!this.eligible(session, userId) || session.captures.has(userId)) return;
    if ((session.jobs.get(userId) ?? 0) >= 2 || this.queue.size >= this.queue.max) {
      this.metrics.dropped += 1;
      return;
    }
    const epoch = session.epochs.get(userId) ?? 0;
    const stream = session.connection.receiver.subscribe(userId, {
      end: { behavior: EndBehaviorType.AfterSilence, duration: 900 },
    });
    const decoder = new prism.opus.Decoder({ rate: 48_000, channels: 2, frameSize: 960 });
    const chunks = [];
    let bytes = 0;
    const capture = { stream, cancelled: false, capped: false };
    session.captures.set(userId, capture);
    const stopAtLimit = () => { capture.capped = true; stream.destroy(); };
    const timeout = setTimeout(stopAtLimit, 15_000);
    const sink = new Writable({ write(chunk, encoding, callback) {
      const remaining = MAX_PCM - bytes;
      if (remaining > 0) {
        const part = chunk.subarray(0, remaining);
        chunks.push(part); bytes += part.length;
      }
      callback();
      if (bytes >= MAX_PCM) setImmediate(stopAtLimit);
    } });
    pipeline(stream, decoder, sink, error => {
      clearTimeout(timeout);
      if (session.captures.get(userId) === capture) session.captures.delete(userId);
      if (!capture.cancelled && session.active && (!error || capture.capped)) {
        const pcm = Buffer.concat(chunks, bytes);
        if (bytes >= MIN_PCM && rms(pcm) >= 0.004) this.enqueue(session, userId, epoch, pcm);
      } else if (error && !capture.cancelled && !capture.capped) this.noteFailure(session);
      // Long monologues are bounded and split, including a speaker who never pauses.
      if (capture.capped && !capture.cancelled && session.active) {
        setImmediate(() => {
          if (session.connection.receiver.speaking.users.has(userId)) this.capture(session, userId);
        });
      }
    });
  }

  enqueue(session, userId, epoch, pcm) {
    const at = Date.now();
    session.lastSpeechAt = at;
    this.metrics.captured += 1;
    session.jobs.set(userId, (session.jobs.get(userId) ?? 0) + 1);
    const release = () => session.jobs.set(userId, Math.max(0, (session.jobs.get(userId) ?? 1) - 1));
    this.queue.add(async () => {
      const valid = () => this.eligible(session, userId) && (session.epochs.get(userId) ?? 0) === epoch;
      const controller = new AbortController();
      session.aborts.set(userId, controller);
      try {
        if (!valid() || Date.now() - at > 45_000) { this.metrics.dropped += 1; return; }
        const result = await this.speech.transcribe(pcmToWav(pcm), controller.signal);
        this.metrics.transcribed += 1;
        if (!valid() || Date.now() - at > 60_000 || result.confidence < 0.45 || !result.text.trim()) return;
        const date = dayKey(at, this.settings.timeZone);
        const award = this.store.award({
          guildId: session.guildId, userId, date, at, text: result.text, confidence: result.confidence,
          matches: matchMemes(result.text, this.memes), previous: session.previous,
          quests: dailyQuests(session.guildId, date, this.memes), cap: this.settings.dailyCap,
        });
        if (award.points !== 0) this.nicknames?.request(session.guildId, userId);
        if (award.points > 0) {
          this.metrics.awarded += 1;
          session.lastAwardAt = Date.now();
          session.previous = { guildId: session.guildId, userId, at,
            families: [...new Set(award.accepted.map(meme => meme.family))] };
        } else if (award.points < 0) {
          this.metrics.penalized += 1;
          if (session.previous?.userId === userId) session.previous = null;
        }
      } catch (error) {
        if (!controller.signal.aborted) this.noteFailure(session);
      } finally {
        if (session.aborts.get(userId) === controller) session.aborts.delete(userId);
        release();
      }
    }, { key: `${session.guildId}:${userId}`, onDrop: () => { release(); this.metrics.dropped += 1; } });
  }

  revoke(guildId, userId) {
    const session = this.sessions.get(guildId);
    if (!session) return;
    session.epochs.set(userId, (session.epochs.get(userId) ?? 0) + 1);
    const capture = session.captures.get(userId);
    if (capture) { capture.cancelled = true; capture.stream.destroy(); }
    session.aborts.get(userId)?.abort();
    this.queue.cancel(`${guildId}:${userId}`);
    if (session.previous?.userId === userId) session.previous = null;
  }

  async recover(session) {
    if (!session.active || session.recovering) return;
    session.recovering = true;
    for (const userId of new Set([...session.captures.keys(), ...session.jobs.keys()])) {
      this.revoke(session.guildId, userId);
    }
    try {
      await Promise.race([
        entersState(session.connection, VoiceConnectionStatus.Signalling, 5000),
        entersState(session.connection, VoiceConnectionStatus.Connecting, 5000),
      ]);
      await entersState(session.connection, VoiceConnectionStatus.Ready, 20_000);
    } catch {
      this.stop(session.guildId);
      void session.output.send('Связь с голосовым каналом потеряна. Для нового входа — /join.').catch(() => {});
    } finally { session.recovering = false; }
  }

  noteFailure(session) {
    this.metrics.failed += 1;
    if (!session.active || Date.now() - session.lastWarningAt < 120_000) return;
    session.lastWarningAt = Date.now();
    console.warn('Ошибка голосового приёма или STT. Проверьте /status, сеть и состояние STT.');
    void session.output.send('⚠️ Возникла ошибка голоса или распознавания. Часть фраз могла пропасть. '
      + 'Проверь /status; администратору — логи STT и доступность UDP.').catch(() => {});
  }

  checkIdle() {
    for (const session of this.sessions.values()) {
      const channel = this.client.channels.cache.get(session.channelId);
      const humans = channel?.members?.filter(member => !member.user.bot).size ?? 0;
      if (humans) { session.emptyAt = null; continue; }
      session.emptyAt ??= Date.now();
      if (Date.now() - session.emptyAt >= this.settings.idleMinutes * 60_000) {
        this.stop(session.guildId);
        void session.output.send('Канал опустел — книгу ауры закрыл. Вернусь по /join.').catch(() => {});
      }
    }
  }

  dispose(session) {
    if (!session.active) return;
    session.active = false;
    for (const userId of new Set([...session.captures.keys(), ...session.jobs.keys()])) {
      this.revoke(session.guildId, userId);
    }
    this.sessions.delete(session.guildId);
  }
  stop(guildId) {
    const session = this.sessions.get(guildId);
    if (!session) return false;
    this.dispose(session);
    if (session.connection.state.status !== VoiceConnectionStatus.Destroyed) session.connection.destroy();
    return true;
  }
  close() {
    clearInterval(this.idleTimer);
    for (const guildId of [...this.sessions.keys()]) this.stop(guildId);
    this.queue.close();
  }
}
