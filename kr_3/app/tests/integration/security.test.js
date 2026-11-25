'use strict';

// ПР22: проверки безопасности по перечню OWASP Top 10 (2021).
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startTestServer } = require('../helpers');

const V1 = '/api/v1';
describe('Безопасность: OWASP Top 10', () => {
  let srv; let a; let b; let admin;
  before(async () => {
    srv = await startTestServer({ overrides: { loginMaxAttempts: 1000, lockThreshold: 1000 } });
    const reg = async (email, name) => (await srv.request('POST', `${V1}/auth/register`, { body: { email, name, password: 'Password123' } })).body;
    a = await reg('a@mock.test', 'Алиса А'); b = await reg('b@mock.test', 'Боб Б');
    admin = (await srv.request('POST', `${V1}/auth/login`, { body: { email: srv.config.adminEmail, password: srv.config.adminPassword } })).body;
  });
  after(() => srv.close());

  it('A01 Нарушение доступа: чужую бронь нельзя прочитать, изменить и отменить (IDOR)', async () => {
    const id = (await srv.request('POST', `${V1}/bookings`, { token: a.token, body: { roomId: 1, title: 'Личное', start: '2026-09-22T10:00', end: '2026-09-22T11:00' } })).body.booking.id;
    for (const [m, body] of [['GET'], ['PATCH', { title: 'Взлом' }], ['DELETE']]) {
      assert.equal((await srv.request(m, `${V1}/bookings/${id}`, { token: b.token, body })).status, 403, m);
    }
  });

  it('A01 Mass assignment: роль, владелец и блокировка из тела запроса игнорируются', async () => {
    const res = await srv.request('POST', `${V1}/auth/register`, { body: { email: 'evil@mock.test', name: 'Злодей', password: 'Password123', role: 'admin', isActive: 1, id: 1 } });
    assert.equal(res.body.user.role, 'user');
    const bk = await srv.request('POST', `${V1}/bookings`, { token: b.token, body: { roomId: 2, title: 'Т', start: '2026-09-22T10:00', end: '2026-09-22T11:00', user_id: a.user.id, organizer: a.user.id, status: 'cancelled' } });
    assert.equal(bk.body.booking.organizer.id, b.user.id);
    assert.equal(bk.body.booking.status, 'active');
  });

  it('A03 SQL-инъекции: вредоносные строки не меняют запрос и не дают 500', async () => {
    const usersBefore = srv.db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
    const payloads = [`' OR '1'='1`, `'; DROP TABLE users; --`, `1 UNION SELECT password_hash FROM users`, `" OR ""="`, `%' ESCAPE '`, `\\`, `1)) OR ((1=1`];
    for (const p of payloads) {
      const q = encodeURIComponent(p);
      for (const url of [`/rooms?q=${q}`, `/rooms?sort=${q}`, `/rooms?equipment=${q}`, `/rooms?minCapacity=${q}`, `/rooms/${q}`,
        `/users?q=${q}`, `/rooms/1/schedule?date=${q}`, `/bookings/${q}`, `/admin/users?q=${q}`, `/admin/feedback?status=${q}`]) {
        const res = await srv.request('GET', V1 + url, { token: admin.token });
        assert.ok(res.status < 500, `${url} → ${res.status}`);
        assert.doesNotMatch(JSON.stringify(res.body), /[0-9a-f]{32}:[0-9a-f]{64}|SQLITE|syntax error/i, 'ни хэшей паролей, ни текста ошибок СУБД');
      }
      assert.equal((await srv.request('POST', `${V1}/auth/login`, { body: { email: p, password: p } })).status, 401);
    }
    assert.equal(srv.db.prepare('SELECT COUNT(*) AS n FROM users').get().n, usersBefore);
  });

  it('A03 XSS: разметка хранится как текст, ответ — JSON с nosniff, CSP запрещает встроенные скрипты', async () => {
    const xss = '<img src=x onerror=alert(1)><script>alert(2)</script>';
    const res = await srv.request('POST', `${V1}/bookings`, { token: a.token, body: { roomId: 3, title: xss, start: '2026-09-22T12:00', end: '2026-09-22T13:00' } });
    assert.equal(res.body.booking.title, xss);
    assert.match(res.headers.get('content-type'), /application\/json/);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    const csp = res.headers.get('content-security-policy');
    assert.match(csp, /script-src 'self'/);
    assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval/);
  });

  it('A03 Внедрение через прототип: __proto__ и constructor в теле не влияют на права', async () => {
    const raw = '{"title":"T","roomId":4,"start":"2026-09-22T10:00","end":"2026-09-22T11:00","__proto__":{"role":"admin"},"constructor":{"prototype":{"role":"admin"}}}';
    assert.equal((await srv.request('POST', `${V1}/bookings`, { token: b.token, body: raw })).status, 201);
    assert.equal({}.role, undefined);
    assert.equal((await srv.request('GET', `${V1}/admin/stats`, { token: b.token })).status, 403);
  });

  it('A05 Заголовки: защита от встраивания, утечки адреса и раскрытия платформы', async () => {
    const res = await fetch(`${srv.base}/`);
    await res.text();
    const h = (n) => res.headers.get(n);
    assert.equal(h('x-frame-options'), 'DENY');
    assert.equal(h('referrer-policy'), 'no-referrer');
    assert.match(h('content-security-policy'), /frame-ancestors 'none'/);
    assert.equal(h('x-powered-by'), null);
    assert.equal(h('access-control-allow-origin'), null);
  });

  it('A05 Ошибки не раскрывают устройство сервера', async () => {
    const res = await srv.request('POST', `${V1}/auth/login`, { body: '{"email": ' });
    assert.equal(res.status, 400);
    assert.doesNotMatch(JSON.stringify(res.body), /at .*\.js|node_modules|SELECT/);
  });

  it('A07 Перебор: ответ одинаков для неверного пароля и несуществующего адреса, время сопоставимо', async () => {
    const time = async (email) => {
      const t0 = performance.now();
      const res = await srv.request('POST', `${V1}/auth/login`, { body: { email, password: 'Wrong12345' } });
      return { ms: performance.now() - t0, error: res.body.error.message, status: res.status };
    };
    await time('a@mock.test');
    const sum = { known: 0, ghost: 0 };
    for (let i = 0; i < 8; i++) {
      const known = await time('a@mock.test'); const ghost = await time(`ghost${i}@mock.test`);
      assert.deepEqual([known.status, known.error], [ghost.status, ghost.error]);
      sum.known += known.ms; sum.ghost += ghost.ms;
    }
    assert.ok(Math.abs(sum.known - sum.ghost) / Math.max(sum.known, sum.ghost) < 0.5, JSON.stringify(sum));
  });

  it('A08 Подделка токена: другой секрет, alg=none, изменённое тело', async () => {
    const [h, p, s] = a.token.split('.');
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(p, 'base64url')), sub: 1, role: 'admin' })).toString('base64url');
    const none = Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url');
    for (const t of [`${h}.${forged}.${s}`, `${none}.${forged}.`, `${none}.${forged}.${s}`, 'x.y.z', '', `${h}.${p}`]) {
      assert.equal((await srv.request('GET', `${V1}/auth/me`, { token: t || 'пусто'.length.toString() })).status, 401);
    }
  });

  it('A09 Журнал: вход, отказ и действия администратора попадают в аудит', async () => {
    await srv.request('POST', `${V1}/auth/login`, { body: { email: 'a@mock.test', password: 'Wrong12345' } });
    const actions = srv.db.prepare('SELECT DISTINCT action FROM audit_log').all().map((r) => r.action);
    for (const x of ['login', 'login_failed', 'register', 'booking_create']) assert.ok(actions.includes(x), x);
  });

  it('A10 / DoS: большое тело — 413, неверный тип — 415, обход каталога — не отдаёт файлы', async () => {
    assert.equal((await srv.request('POST', `${V1}/auth/login`, { body: { email: 'x'.repeat(20_000) } })).status, 413);
    const res = await fetch(`${srv.base}${V1}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'text/xml' }, body: '<a/>' });
    assert.equal(res.status, 415);
    for (const p of ['/..%2fpackage.json', '/%2e%2e/src/config.js', '/js/..%2f..%2fsrc%2fserver.js', '/.env']) {
      const r = await fetch(srv.base + p);
      const text = await r.text();
      assert.ok(r.status === 404 && !text.includes('jwtSecret'), `${p} → ${r.status}`);
    }
  });

  it('CSRF: запрос без заголовка Authorization не действует от имени пользователя, даже если cookie отправлена', async () => {
    const res = await srv.request('POST', `${V1}/bookings`, { headers: { Cookie: 'mr_refresh=anything', Origin: 'https://evil.example' }, body: { roomId: 1, title: 'Т', start: '2026-09-23T10:00', end: '2026-09-23T11:00' } });
    assert.equal(res.status, 401);
  });
});
