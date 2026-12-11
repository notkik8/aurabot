import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { VoiceManager } from '../src/voice.js';
import { Store } from '../src/store.js';
import { loadLexicon } from '../src/lexicon.js';
import { config } from '../src/config.js';
import { commands } from '../src/commands.js';

const tick = () => new Promise(resolve => setImmediate(resolve));
function fixture(speech) {
  const member = { user: { bot: false }, voice: { channelId: 'channel' } };
  const client = { guilds: { cache: new Map([['g', { members: { cache: new Map([['u', member]]) } }]]) } };
  const store = new Store(':memory:'); store.setConsent('g', 'u', true);
  const voice = new VoiceManager({ client, store, speech, memes: loadLexicon(),
    settings: { timeZone: 'Europe/Moscow', dailyCap: 300, idleMinutes: 5 } });
  const connection = { state: { status: 'ready' }, destroy() { this.state.status = 'destroyed'; } };
  const session = { guildId: 'g', channelId: 'channel', active: true, connection,
    captures: new Map(), jobs: new Map(), epochs: new Map(), aborts: new Map(),
    output: { send: async () => {} }, lastWarningAt: Date.now() };
  voice.sessions.set('g', session);
  return { voice, session, store, close() { voice.close(); store.close(); } };
}

test('revoking and re-enabling consent cannot resurrect an in-flight transcript', async () => {
  let resolveSpeech;
  const f = fixture({ transcribe: () => new Promise(resolve => { resolveSpeech = resolve; }) });
  try {
    f.voice.enqueue(f.session, 'u', 0, Buffer.alloc(10));
    await tick();
    f.voice.revoke('g', 'u'); f.store.setConsent('g', 'u', false);
    f.store.setConsent('g', 'u', true);
    resolveSpeech({ text: 'пантера', confidence: 0.9 });
    await tick();
    assert.equal(f.store.profile('g', 'u').total, 0);
    assert.equal(f.voice.queue.size, 0);
  } finally { f.close(); }
});

test('a decoded, confident utterance is attributed to its Discord speaker; leave cancels it', async () => {
  const f = fixture({ transcribe: async () => ({ text: 'пантера', confidence: 0.9 }) });
  const nicknameRequests = [];
  f.voice.nicknames = { request: (...args) => nicknameRequests.push(args) };
  try {
    f.voice.enqueue(f.session, 'u', 0, Buffer.alloc(10));
    await tick();
    assert.ok(f.store.profile('g', 'u').total >= 8);
    assert.equal(f.store.profile('g', 'other').total, 0);
    assert.deepEqual(nicknameRequests, [['g', 'u']]);
    f.voice.stop('g');
    f.voice.enqueue(f.session, 'u', 0, Buffer.alloc(10));
    await tick();
    assert.equal(f.voice.metrics.awarded, 1);
    assert.equal(nicknameRequests.length, 1);
  } finally { f.close(); }
});

test('receiver uses real Opus pipeline and refuses participants without opt-in', async () => {
  let calls = 0;
  const f = fixture({ transcribe: async () => ({ text: '', confidence: 0 }) });
  const speaking = new EventEmitter(); speaking.users = new Map();
  let source;
  f.session.connection.receiver = { speaking, subscribe() { calls += 1; source = new PassThrough(); return source; } };
  try {
    f.store.setConsent('g', 'u', false);
    f.voice.capture(f.session, 'u'); assert.equal(calls, 0);
    f.store.setConsent('g', 'u', true);
    f.voice.capture(f.session, 'u'); assert.equal(calls, 1);
    source.end(Buffer.from([0xf8, 0xff, 0xfe]));
    await tick();
    assert.equal(f.session.captures.size, 0);
    assert.equal(f.voice.metrics.failed, 0);
    assert.equal(f.voice.metrics.captured, 0, 'silence and short speech are not transcribed');
  } finally { f.close(); }
});

test('a voice farming penalty reduces the balance, refreshes the nickname and clears relay context', async () => {
  const f = fixture({ transcribe: async () => ({ text: 'пантера пантера пантера пантера', confidence: 0.95 }) });
  const requests = [];
  f.voice.nicknames = { request: (...args) => requests.push(args) };
  f.store.db.prepare('UPDATE profiles SET total=50 WHERE guild_id=? AND user_id=?').run('g', 'u');
  f.session.previous = { userId: 'u', guildId: 'g', at: Date.now(), families: ['squad'] };
  try {
    f.voice.enqueue(f.session, 'u', 0, Buffer.alloc(10)); await tick();
    assert.equal(f.store.profile('g', 'u').total, 45);
    assert.equal(f.voice.metrics.penalized, 1);
    assert.equal(f.voice.metrics.awarded, 0);
    assert.equal(f.session.previous, null);
    assert.deepEqual(requests, [['g', 'u']]);
  } finally { f.close(); }
});

test('slash commands serialize within Discord limits and config rejects invalid credentials', () => {
  assert.equal(commands.length, 9);
  assert.equal(new Set(commands.map(command => command.name)).size, commands.length);
  assert.ok(commands.every(command => /^[a-z_]{1,32}$/.test(command.name) && command.description.length <= 100));
  assert.throws(() => config({}), /DISCORD_TOKEN/);
  assert.throws(() => config({ DISCORD_TOKEN: 'x', DISCORD_CLIENT_ID: '123456789012345678',
    DISCORD_GUILD_ID: '123456789012345678', DAILY_AURA_CAP: 'oops' }), /DAILY_AURA_CAP/);
});
