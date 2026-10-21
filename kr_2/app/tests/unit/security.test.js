'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('../../src/security/jwt');
const { hashPassword, verifyPassword } = require('../../src/security/password');
const { TTLCache } = require('../../src/cache');
const { requireDateTime, requirePassword, requireEmail } = require('../../src/validation');

const SECRET = 'x'.repeat(32);

test('пароль: хэш с солью, проверка верного и неверного пароля', async () => {
  const h1 = await hashPassword('Secret123');
  const h2 = await hashPassword('Secret123');
  assert.notEqual(h1, h2, 'одинаковые пароли дают разные хэши (соль)');
  assert.equal(await verifyPassword('Secret123', h1), true);
  assert.equal(await verifyPassword('Secret124', h1), false);
  assert.equal(await verifyPassword('Secret123', 'мусор'), false);
});

test('JWT: подпись и проверка', () => {
  const token = jwt.sign({ sub: 7, role: 'user' }, SECRET, 60);
  const payload = jwt.verify(token, SECRET);
  assert.equal(payload.sub, 7);
  assert.equal(payload.role, 'user');
});

test('JWT: подделка payload, чужой секрет, alg=none, просрочка', () => {
  const token = jwt.sign({ sub: 7, role: 'user' }, SECRET, 60);
  const [h, , s] = token.split('.');
  const forged = Buffer.from(JSON.stringify({ sub: 7, role: 'admin', exp: 9e9 })).toString('base64url');
  assert.equal(jwt.verify(`${h}.${forged}.${s}`, SECRET), null);
  assert.equal(jwt.verify(token, 'y'.repeat(32)), null);

  const none = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
  assert.equal(jwt.verify(`${none}.${forged}.`, SECRET), null);

  assert.equal(jwt.verify(jwt.sign({ sub: 1 }, SECRET, -1), SECRET), null);
  assert.equal(jwt.verify('abc', SECRET), null);
});

test('TTL-кэш: попадание, истечение, инвалидация по префиксу', async () => {
  const cache = new TTLCache({ ttlMs: 30 });
  let calls = 0;
  const compute = () => ++calls;
  assert.equal(cache.wrap('rooms:1', compute), 1);
  assert.equal(cache.wrap('rooms:1', compute), 1);
  assert.equal(cache.stats.hits, 1);
  cache.set('schedule:1', 'x');
  cache.invalidate('rooms:');
  assert.equal(cache.get('rooms:1'), undefined);
  assert.equal(cache.get('schedule:1'), 'x');
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(cache.get('schedule:1'), undefined);
});

test('TTL-кэш: ограничение размера', () => {
  const cache = new TTLCache({ maxEntries: 2 });
  cache.set('a', 1); cache.set('b', 2); cache.set('c', 3);
  assert.equal(cache.get('a'), undefined);
  assert.equal(cache.get('c'), 3);
});

test('валидация даты/времени, пароля, email', () => {
  assert.equal(requireDateTime('2026-09-22T10:00', 'start'), '2026-09-22 10:00');
  assert.throws(() => requireDateTime('2026-02-30T10:00', 'start'), /несуществующую/);
  assert.throws(() => requireDateTime("2026-09-22'; DROP TABLE users;--", 'start'), /формате/);
  assert.throws(() => requirePassword('short1'), /8/);
  assert.throws(() => requirePassword('onlyletters'), /цифры/);
  assert.equal(requireEmail('  User@Mail.RU '), 'user@mail.ru');
  assert.throws(() => requireEmail('not-an-email'), /email/);
});
