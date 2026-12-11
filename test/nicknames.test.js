import test from 'node:test';
import assert from 'node:assert/strict';
import { PermissionFlagsBits, PermissionsBitField } from 'discord.js';
import { auraNickname, NicknameManager } from '../src/nicknames.js';
import { Store } from '../src/store.js';

const tick = () => new Promise(resolve => setImmediate(resolve));
function fixture(nickname = 'Катя') {
  const store = new Store(':memory:');
  store.setConsent('g', 'u', true);
  let now = 1_000_000;
  const writes = [];
  const guild = { id: 'g', ownerId: 'owner', members: {
    me: { permissions: new PermissionsBitField([PermissionFlagsBits.ManageNicknames]) },
    fetch: async options => { assert.equal(options.user, 'u'); assert.equal(options.force, true); return member; },
    fetchMe: async options => { assert.equal(options.force, true); return guild.members.me; },
  }, roles: { fetch: async () => {} } };
  const member = { id: 'u', guild, nickname, manageable: true,
    user: { bot: false, globalName: 'Катя', username: 'katya' },
    async setNickname(value) { writes.push(value); this.nickname = value; },
  };
  const client = { guilds: { cache: new Map([['g', guild]]) }, isReady: () => true };
  const options = { client, store, guildId: 'g', now: () => now, logger: () => {}, autoStart: false };
  let manager = new NicknameManager(options);
  return { store, guild, member, writes, get manager() { return manager; },
    name(total, base = 'Катя') { return `${base} | ${total} ${store.emoji('g', 'u')}`; },
    advance(ms = 30_000) { now += ms; },
    points(total) { store.db.prepare('UPDATE profiles SET total=? WHERE guild_id=? AND user_id=?').run(total, 'g', 'u'); },
    restart() { manager.close(); manager = new NicknameManager(options); },
    close() { manager.close(); store.close(); },
  };
}

test('nickname fits Discord length and never splits a complete emoji sequence', () => {
  assert.equal(auraNickname('Катя', 250), 'Катя | 250 ✦');
  assert.equal(auraNickname('Катя', 250, '🐺'), 'Катя | 250 🐺');
  const family = '👩‍👩‍👧‍👦';
  const name = auraNickname(family.repeat(5), 12345);
  assert.ok(name.length <= 32);
  assert.ok(name.endsWith(' | 12345 ✦'));
  assert.ok([family, family.repeat(2)].includes(name.split(' | ')[0]));
  assert.equal(auraNickname('x'.repeat(32), 0).length, 32);
});

test('latest balance is coalesced, edits wait 30 seconds, and startup sync does not duplicate suffixes', async () => {
  const f = fixture();
  try {
    f.manager.queueAll(); await f.manager.flushOne();
    assert.equal(f.member.nickname, f.name(0));
    f.points(8); f.manager.request('g', 'u');
    f.points(23); f.manager.request('g', 'u');
    await f.manager.flushOne(); assert.equal(f.writes.length, 1);
    f.advance(); await f.manager.flushOne();
    assert.equal(f.member.nickname, f.name(23));
    assert.equal(f.writes.length, 2);
    f.restart(); f.points(5); f.manager.queueAll(); await f.manager.flushOne();
    assert.equal(f.member.nickname, f.name(5), 'nickname also reflects a reduced balance');
    assert.equal(f.store.nickname('g', 'u').original_nickname, 'Катя');
    f.manager.request('elsewhere', 'u'); assert.equal(f.manager.size, 0);
  } finally { f.close(); }
});

test('opt-out restores the full original name, including absence of a server nickname', async () => {
  for (const original of [null, 'ОченьДлинноеИсходноеИмяУчастника12']) {
    const f = fixture(original);
    try {
      f.manager.request('g', 'u'); await f.manager.flushOne();
      assert.ok(f.member.nickname.endsWith(` | 0 ${f.store.emoji('g', 'u')}`));
      f.store.setConsent('g', 'u', false); f.manager.request('g', 'u');
      f.advance(); await f.manager.flushOne();
      assert.equal(f.member.nickname, original);
      assert.equal(f.store.nickname('g', 'u'), null);
    } finally { f.close(); }
  }
});

test('manual renames become the new base and are not overwritten on opt-out', async () => {
  const f = fixture();
  try {
    f.manager.request('g', 'u'); await f.manager.flushOne();
    f.member.nickname = 'Пантера'; f.points(50); f.advance();
    f.manager.request('g', 'u'); await f.manager.flushOne();
    assert.equal(f.member.nickname, f.name(50, 'Пантера'));
    assert.equal(f.store.nickname('g', 'u').original_nickname, 'Пантера');
    f.member.nickname = 'Имя от модератора';
    f.store.setConsent('g', 'u', false); f.advance();
    f.manager.request('g', 'u'); await f.manager.flushOne();
    assert.equal(f.member.nickname, 'Имя от модератора');
    assert.equal(f.store.nickname('g', 'u'), null);
  } finally { f.close(); }
});

test('owner, missing permission and role hierarchy are reported without forbidden API writes', async () => {
  for (const scenario of ['owner', 'permission', 'hierarchy']) {
    const f = fixture();
    try {
      if (scenario === 'owner') f.guild.ownerId = 'u';
      if (scenario === 'permission') f.guild.members.me.permissions = new PermissionsBitField();
      if (scenario === 'hierarchy') f.member.manageable = false;
      f.manager.request('g', 'u'); await f.manager.flushOne();
      assert.equal(f.writes.length, 0);
      assert.equal(f.manager.stats.failed, 1);
      await f.manager.flushOne(); assert.equal(f.manager.stats.failed, 1, 'blocked jobs back off');
      f.guild.ownerId = 'owner'; f.member.manageable = true;
      f.guild.members.me.permissions = new PermissionsBitField([PermissionFlagsBits.ManageNicknames]);
      f.manager.request('g', 'u', { force: true }); await f.manager.flushOne();
      assert.equal(f.member.nickname, f.name(0));
    } finally { f.close(); }
  }
});

test('lost API response is recoverable after restart without losing the original name', async () => {
  const f = fixture();
  try {
    f.member.setNickname = async value => { f.member.nickname = value; throw new Error('Response lost'); };
    f.manager.request('g', 'u'); await f.manager.flushOne();
    assert.equal(f.store.nickname('g', 'u').pending_nickname, f.name(0));
    f.restart(); f.manager.queueAll(); await f.manager.flushOne();
    assert.equal(f.store.nickname('g', 'u').original_nickname, 'Катя');
    assert.equal(f.store.nickname('g', 'u').pending_nickname, null);
    f.member.setNickname = async value => { f.member.nickname = value; };
    f.store.setConsent('g', 'u', false); f.manager.request('g', 'u'); await f.manager.flushOne();
    assert.equal(f.member.nickname, 'Катя');
  } finally { f.close(); }
});

test('delete during an in-flight edit restores the name and never recreates deleted data', async () => {
  const f = fixture();
  let finish;
  try {
    let first = true;
    f.member.setNickname = async value => {
      if (first) { first = false; await new Promise(resolve => { finish = resolve; }); }
      f.member.nickname = value;
    };
    f.points(100); f.manager.request('g', 'u');
    const running = f.manager.flushOne(); await tick();
    const snapshot = f.store.nickname('g', 'u');
    f.store.deleteUser('g', 'u'); f.manager.request('g', 'u', { snapshot });
    finish(); await running;
    assert.equal(f.store.nickname('g', 'u'), null);
    assert.equal(f.store.profile('g', 'u').total, 0);
    f.advance(); await f.manager.flushOne();
    assert.equal(f.member.nickname, 'Катя');
    assert.equal(f.store.nickname('g', 'u'), null);
    assert.equal(f.manager.size, 0);
  } finally { f.close(); }
});

test('re-enabling participation during restoration converges to current aura', async () => {
  const f = fixture();
  let finish;
  try {
    f.manager.request('g', 'u'); await f.manager.flushOne();
    f.store.setConsent('g', 'u', false); f.advance();
    f.member.setNickname = async value => { await new Promise(resolve => { finish = resolve; }); f.member.nickname = value; };
    f.manager.request('g', 'u'); const running = f.manager.flushOne(); await tick();
    f.store.setConsent('g', 'u', true); f.points(75); f.manager.request('g', 'u');
    finish(); await running;
    f.member.setNickname = async value => { f.member.nickname = value; };
    f.advance(); await f.manager.flushOne();
    assert.equal(f.member.nickname, f.name(75));
    assert.equal(f.store.nickname('g', 'u').original_nickname, 'Катя');
  } finally { f.close(); }
});

test('shutdown during a network request does not touch the closed database', async () => {
  const f = fixture();
  let finish;
  f.guild.members.fetch = async () => new Promise(resolve => { finish = () => resolve(f.member); });
  f.manager.request('g', 'u'); const running = f.manager.flushOne();
  await tick(); f.close(); finish(); await running;
});

test('live role permissions replace stale cached bot permissions before changing a nickname', async () => {
  const f = fixture();
  let refreshed = false;
  f.guild.members.me.permissions = new PermissionsBitField();
  f.guild.roles.fetch = async () => {
    refreshed = true;
    f.guild.members.me.permissions = new PermissionsBitField([PermissionFlagsBits.ManageNicknames]);
  };
  try {
    f.manager.request('g', 'u'); await f.manager.flushOne();
    assert.equal(refreshed, true);
    assert.equal(f.member.nickname, f.name(0));
    assert.equal(f.manager.stats.failed, 0);
  } finally { f.close(); }
});

test('personal diagnosis distinguishes disabled participation, owner, missing permission and higher roles', async () => {
  const f = fixture();
  try {
    f.store.setConsent('g', 'u', false);
    assert.ok((await f.manager.describe('g', 'u')).includes('Участие выключено'));
    assert.equal(f.store.profile('g', 'u').consent, 0, 'diagnosis never opts anyone in');
    f.store.setConsent('g', 'u', true); f.guild.ownerId = 'u';
    assert.ok((await f.manager.describe('g', 'u')).includes('владельца'));
    f.guild.ownerId = 'owner'; f.guild.members.me.permissions = new PermissionsBitField();
    assert.ok((await f.manager.describe('g', 'u')).includes('Управлять никнеймами'));
    f.guild.members.me.permissions = new PermissionsBitField([PermissionFlagsBits.ManageNicknames]);
    f.member.manageable = false;
    f.member.roles = { highest: { name: 'Старший игрок' } };
    f.guild.members.me.roles = { highest: { name: 'aurabot' } };
    assert.ok((await f.manager.describe('g', 'u')).includes('Старший игрок'));
    f.member.manageable = true;
    f.manager.request('g', 'u'); await f.manager.flushOne();
    assert.ok((await f.manager.describe('g', 'u')).includes('актуальную ауру'));
  } finally { f.close(); }
});

test('personal API errors remain attached to the affected user and clear after success', async () => {
  const f = fixture();
  const original = f.member.setNickname;
  try {
    f.member.setNickname = async () => { throw Object.assign(new Error('Not shown to users'), { code: 50013 }); };
    f.manager.request('g', 'u'); await f.manager.flushOne();
    assert.ok((await f.manager.describe('g', 'u')).includes('50013'));
    f.member.setNickname = original;
    f.advance(); f.manager.request('g', 'u', { force: true }); await f.manager.flushOne();
    assert.ok(!(await f.manager.describe('g', 'u')).includes('50013'));
    assert.equal(f.manager.lastErrors.size, 0);
  } finally { f.close(); }
});
