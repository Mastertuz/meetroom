'use strict';

// ПР20: сессии, обновление токенов, отзыв, блокировка входа, управление учётными записями.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { startTestServer } = require('../helpers');
const jwt = require('../../src/security/jwt');

const V1 = '/api/v1';
const PASSWORD = 'Password123';
const cookieOf = (res) => /mr_refresh=([^;]*)/.exec(res.headers.get('set-cookie') || '')?.[1];
const CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0 Safari/537.36';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1 Version/18.0 Mobile/15E148 Safari/604.1';

describe('Сессии и токены', () => {
  let srv; let n = 0;
  before(async () => { srv = await startTestServer({ overrides: { loginMaxAttempts: 1000, registerMaxPerWindow: 1000, refreshMaxPerMinute: 1000 } }); });
  after(() => srv.close());

  const newUser = async (headers) => {
    const email = `user${++n}@mock.test`;
    const res = await srv.request('POST', `${V1}/auth/register`, { body: { email, name: `Пользователь ${n}`, password: PASSWORD }, headers });
    return { email, token: res.body.token, refresh: cookieOf(res), res, id: res.body.user.id };
  };
  const login = (email, password = PASSWORD, headers) => srv.request('POST', `${V1}/auth/login`, { body: { email, password }, headers });
  const refresh = (token, headers) => srv.request('POST', `${V1}/auth/refresh`, { headers: { Cookie: `mr_refresh=${token}`, ...headers } });
  const me = (token) => srv.request('GET', `${V1}/auth/me`, { token });

  it('вход выдаёт короткий access-токен и cookie HttpOnly; SameSite=Strict с узким путём', async () => {
    const u = await newUser();
    assert.equal(u.res.body.expiresIn, 900);
    const cookie = u.res.headers.get('set-cookie');
    for (const part of [/HttpOnly/, /SameSite=Strict/, /Path=\/api\/v1\/auth/, /Max-Age=1209600/]) assert.match(cookie, part);
    assert.equal(u.res.headers.get('cache-control'), 'no-store');
    assert.equal(u.res.body.refresh, undefined, 'refresh-токен не попадает в тело ответа');
  });

  it('в БД лежит только хэш refresh-токена', async () => {
    const u = await newUser();
    const rows = srv.db.prepare('SELECT token_hash FROM refresh_tokens').all().map((r) => r.token_hash);
    assert.ok(rows.includes(crypto.createHash('sha256').update(u.refresh).digest('hex')));
    assert.ok(!rows.includes(u.refresh));
  });

  it('обмен refresh-токена выдаёт новую пару, новый токен отличается от старого', async () => {
    const u = await newUser();
    const r = await refresh(u.refresh);
    assert.equal(r.status, 200);
    assert.notEqual(cookieOf(r), u.refresh);
    assert.equal((await me(r.body.token)).status, 200);
  });

  it('повторное использование погашенного токена отзывает всю сессию (признак кражи)', async () => {
    const u = await newUser();
    const next = await refresh(u.refresh);
    srv.advance(60); // позже, чем окно одновременных вкладок
    assert.equal((await refresh(u.refresh)).status, 401);
    assert.equal((await refresh(cookieOf(next))).status, 401, 'новый токен той же сессии тоже недействителен');
    assert.equal((await me(next.body.token)).status, 401, 'access-токен перестал действовать сразу');
    assert.equal(srv.db.prepare(`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'refresh_reuse' AND entity_id = ?`).get(u.id).n, 1);
  });

  it('две вкладки могут обновиться одновременно: сессия не рвётся, второй refresh-токен не выдаётся', async () => {
    const u = await newUser();
    assert.equal((await refresh(u.refresh)).status, 200);
    const second = await refresh(u.refresh);
    assert.equal(second.status, 200);
    assert.equal(cookieOf(second), undefined);
  });

  it('без cookie, с чужого сайта, с подделкой — отказ', async () => {
    const u = await newUser();
    assert.equal((await srv.request('POST', `${V1}/auth/refresh`)).status, 401);
    assert.equal((await refresh('несуществующий'.length)).status, 401);
    assert.equal((await refresh(u.refresh, { Origin: 'https://evil.example' })).status, 403);
    assert.equal((await refresh(u.refresh, { Origin: 'null' })).status, 403);
    assert.equal((await refresh(u.refresh, { Origin: srv.base })).status, 200);
  });

  it('выход отзывает сессию немедленно, другие устройства продолжают работать', async () => {
    const u = await newUser();
    const other = await login(u.email);
    assert.equal((await srv.request('POST', `${V1}/auth/logout`, { token: u.token })).status, 204);
    assert.equal((await me(u.token)).status, 401);
    assert.equal((await refresh(u.refresh)).status, 401);
    assert.equal((await me(other.body.token)).status, 200);
  });

  it('список устройств, завершение одного, выход на всех', async () => {
    const u = await newUser({ 'User-Agent': CHROME });
    const phone = await login(u.email, PASSWORD, { 'User-Agent': IPHONE });
    const { sessions } = (await srv.request('GET', `${V1}/auth/sessions`, { token: u.token })).body;
    assert.equal(sessions.length, 2);
    assert.deepEqual(sessions.map((s) => `${s.device}/${s.browser}`).sort(), ['desktop/Chrome', 'mobile/Safari']);
    assert.equal(sessions.filter((s) => s.current).length, 1);
    const mobile = sessions.find((s) => s.device === 'mobile');
    assert.equal((await srv.request('DELETE', `${V1}/auth/sessions/${mobile.id}`, { token: u.token })).status, 204);
    assert.equal((await me(phone.body.token)).status, 401);
    assert.equal((await srv.request('DELETE', `${V1}/auth/sessions/${mobile.id}`, { token: u.token })).status, 404);
    assert.equal((await srv.request('DELETE', `${V1}/auth/sessions/abc`, { token: u.token })).status, 400);
    await login(u.email);
    assert.equal((await srv.request('POST', `${V1}/auth/logout-all`, { token: u.token })).body.revoked, 2);
    assert.equal((await me(u.token)).status, 401);
  });

  it('чужую сессию завершить нельзя — она выглядит несуществующей', async () => {
    const a = await newUser(); const b = await newUser();
    const id = (await srv.request('GET', `${V1}/auth/sessions`, { token: b.token })).body.sessions[0].id;
    assert.equal((await srv.request('DELETE', `${V1}/auth/sessions/${id}`, { token: a.token })).status, 404);
    assert.equal((await me(b.token)).status, 200);
  });

  it('смена пароля завершает остальные сессии; старый пароль не подходит', async () => {
    const u = await newUser();
    const other = await login(u.email);
    const change = (body) => srv.request('POST', `${V1}/auth/password`, { token: u.token, body });
    assert.equal((await change({ currentPassword: 'Wrong12345', newPassword: 'NewPass123' })).status, 400);
    assert.equal((await change({ currentPassword: PASSWORD, newPassword: PASSWORD })).status, 400);
    assert.equal((await change({ currentPassword: PASSWORD, newPassword: 'short1' })).status, 400);
    assert.deepEqual((await change({ currentPassword: PASSWORD, newPassword: 'NewPass123' })).body, { revokedSessions: 1 });
    assert.equal((await me(u.token)).status, 200, 'текущее устройство остаётся в системе');
    assert.equal((await me(other.body.token)).status, 401);
    assert.equal((await login(u.email)).status, 401);
    assert.equal((await login(u.email, 'NewPass123')).status, 200);
  });

  it('токен без сессии и с чужой сессией не принимается, даже если подпись верна', async () => {
    const a = await newUser(); const b = await newUser();
    const sidB = JSON.parse(Buffer.from(b.token.split('.')[1], 'base64url')).sid;
    assert.equal((await me(jwt.sign({ sub: a.id, role: 'admin' }, srv.config.jwtSecret, 60))).status, 401);
    assert.equal((await me(jwt.sign({ sub: a.id, role: 'admin', sid: sidB }, srv.config.jwtSecret, 60))).status, 401);
    const elevated = jwt.sign({ sub: b.id, role: 'admin', sid: sidB }, srv.config.jwtSecret, 60);
    assert.equal((await srv.request('GET', `${V1}/admin/stats`, { token: elevated })).status, 403, 'роль берётся из БД, а не из токена');
  });

  it('сессия истекает по сроку', async () => {
    const u = await newUser();
    srv.advance(srv.config.sessionTtlSeconds + 1);
    assert.equal((await refresh(u.refresh)).status, 401);
    assert.equal((await me(u.token)).status, 401);
  });
});

describe('Блокировка входа после серии неудач', () => {
  let srv;
  before(async () => {
    srv = await startTestServer({ overrides: { loginMaxAttempts: 1000, lockThreshold: 3, lockSeconds: 600 } });
    await srv.request('POST', `${V1}/auth/register`, { body: { email: 'lock@mock.test', name: 'Лариса', password: PASSWORD } });
  });
  after(() => srv.close());
  const login = (email, password) => srv.request('POST', `${V1}/auth/login`, { body: { email, password } });

  it('после трёх неудач вход закрыт даже с верным паролем, затем открывается', async () => {
    for (let i = 0; i < 3; i++) assert.equal((await login('lock@mock.test', 'Wrong12345')).status, 401);
    const locked = await login('lock@mock.test', PASSWORD);
    assert.equal(locked.status, 429);
    assert.equal(locked.body.error.code, 'ACCOUNT_LOCKED');
    assert.ok(Number(locked.headers.get('retry-after')) > 0);
    srv.advance(601);
    assert.equal((await login('lock@mock.test', PASSWORD)).status, 200);
  });

  it('несуществующий адрес ведёт себя так же — по блокировке нельзя узнать, есть ли учётная запись', async () => {
    const codes = [];
    for (let i = 0; i < 4; i++) codes.push((await login('ghost@mock.test', 'Wrong12345')).status);
    assert.deepEqual(codes, [401, 401, 401, 429]);
  });

  it('успешный вход сбрасывает счётчик', async () => {
    for (let round = 0; round < 3; round++) {
      await login('lock@mock.test', 'Wrong12345');
      await login('lock@mock.test', 'Wrong12345');
      assert.equal((await login('lock@mock.test', PASSWORD)).status, 200);
    }
  });

  it('старые неудачи не накапливаются бесконечно', async () => {
    await login('lock@mock.test', 'Wrong12345');
    await login('lock@mock.test', 'Wrong12345');
    srv.advance(601);
    await login('lock@mock.test', 'Wrong12345');
    assert.equal((await login('lock@mock.test', PASSWORD)).status, 200);
  });
});

describe('Роли и управление пользователями', () => {
  let srv; let admin; let user;
  before(async () => {
    srv = await startTestServer({ overrides: { loginMaxAttempts: 1000 } });
    admin = (await srv.request('POST', `${V1}/auth/login`, { body: { email: srv.config.adminEmail, password: srv.config.adminPassword } })).body;
    user = (await srv.request('POST', `${V1}/auth/register`, { body: { email: 'kate@mock.test', name: 'Катя Орлова', password: PASSWORD } })).body;
  });
  after(() => srv.close());
  const patch = (id, body, token = admin.token) => srv.request('PATCH', `${V1}/admin/users/${id}`, { token, body });

  it('матрица доступа: аноним 401, сотрудник 403, администратор 2xx', async () => {
    const routes = [['GET', '/admin/stats'], ['GET', '/admin/audit'], ['GET', '/admin/db'], ['GET', '/admin/activity'], ['GET', '/admin/users'],
      ['GET', '/admin/feedback']];
    for (const [m, p] of routes) {
      const codes = [];
      for (const token of [undefined, user.token, admin.token]) codes.push((await srv.request(m, V1 + p, { token })).status);
      assert.deepEqual(codes, [401, 403, 200], p);
    }
  });

  it('список с поиском, без хэшей паролей', async () => {
    const res = await srv.request('GET', `${V1}/admin/users?q=${encodeURIComponent('КАТЯ')}`, { token: admin.token });
    assert.equal(res.body.users.length, 1);
    assert.deepEqual(Object.keys(res.body.users[0]).sort(), ['createdAt', 'email', 'id', 'isActive', 'name', 'role']);
  });

  it('назначение роли действует сразу, без повторного входа', async () => {
    assert.equal((await patch(user.user.id, { role: 'admin' })).body.user.role, 'admin');
    assert.equal((await srv.request('GET', `${V1}/admin/stats`, { token: user.token })).status, 200);
    await patch(user.user.id, { role: 'user' });
    assert.equal((await srv.request('GET', `${V1}/admin/stats`, { token: user.token })).status, 403);
  });

  it('блокировка прекращает сессии и не даёт войти; разблокировка возвращает доступ', async () => {
    assert.equal((await patch(user.user.id, { isActive: false })).body.user.isActive, false);
    assert.equal((await srv.request('GET', `${V1}/auth/me`, { token: user.token })).status, 401);
    const login = () => srv.request('POST', `${V1}/auth/login`, { body: { email: 'kate@mock.test', password: PASSWORD } });
    assert.equal((await login()).status, 401);
    await patch(user.user.id, { isActive: true });
    user = (await login()).body;
    assert.ok(user.token);
  });

  it('нельзя изменить себя, несуществующего, неизвестную роль; пустое изменение — ошибка', async () => {
    assert.equal((await patch(admin.user.id, { role: 'user' })).status, 400);
    assert.equal((await patch(9999, { role: 'user' })).status, 404);
    for (const body of [{ role: 'root' }, { role: '__proto__' }, { isActive: 'yes' }, {}]) assert.equal((await patch(user.user.id, body)).status, 400);
    assert.equal((await patch(admin.user.id, { role: 'user' }, user.token)).status, 403);
  });
});

describe('Персональные данные (152-ФЗ)', () => {
  let srv; let u; let guest;
  before(async () => {
    srv = await startTestServer();
    const reg = async (email, name) => (await srv.request('POST', `${V1}/auth/register`, { body: { email, name, password: PASSWORD } })).body;
    u = await reg('data@mock.test', 'Дарья Данилова');
    guest = await reg('guest@mock.test', 'Глеб Гостев');
    await srv.request('POST', `${V1}/bookings`, { token: u.token, body: { roomId: 1, title: 'Встреча', start: '2026-09-22T10:00', end: '2026-09-22T11:00', participantIds: [guest.user.id] } });
    await srv.request('POST', `${V1}/feedback`, { token: u.token, body: { rating: 5, category: 'idea', message: 'Хочу тёмную тему' } });
  });
  after(() => srv.close());

  it('выгрузка содержит только свои данные и не содержит хэша пароля', async () => {
    const res = await srv.request('GET', `${V1}/users/me/export`, { token: u.token });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-disposition'), /attachment/);
    assert.equal(res.body.profile.email, 'data@mock.test');
    assert.equal(res.body.bookings.length, 1);
    assert.equal(res.body.feedback.length, 1);
    assert.doesNotMatch(JSON.stringify(res.body), /password_hash|guest@mock\.test/);
  });

  it('удаление: неверный пароль — отказ; верный — обезличивание, отмена броней, уведомления, выход', async () => {
    const del = (password) => srv.request('DELETE', `${V1}/users/me`, { token: u.token, body: { password } });
    assert.equal((await del('Wrong12345')).status, 400);
    assert.deepEqual((await del(PASSWORD)).body, { cancelledBookings: 1 });
    const row = srv.db.prepare('SELECT * FROM users WHERE id = ?').get(u.user.id);
    assert.deepEqual([row.name, row.email, row.is_active, row.password_hash], ['Удалённый пользователь', `deleted-${u.user.id}@deleted.invalid`, 0, '-']);
    assert.equal((await srv.request('GET', `${V1}/auth/me`, { token: u.token })).status, 401);
    assert.equal((await srv.request('POST', `${V1}/auth/login`, { body: { email: 'data@mock.test', password: PASSWORD } })).status, 401);
    const notes = (await srv.request('GET', `${V1}/notifications`, { token: guest.token })).body.notifications;
    assert.equal(notes[0].type, 'booking_cancelled');
    const schedule = await srv.request('GET', `${V1}/rooms/1/schedule?date=2026-09-22`, { token: guest.token });
    assert.deepEqual(schedule.body.bookings, [], 'время снова свободно (кэш расписания сброшен)');
  });

  it('единственного администратора удалить нельзя', async () => {
    const a = (await srv.request('POST', `${V1}/auth/login`, { body: { email: srv.config.adminEmail, password: srv.config.adminPassword } })).body;
    const res = await srv.request('DELETE', `${V1}/users/me`, { token: a.token, body: { password: srv.config.adminPassword } });
    assert.equal(res.status, 400);
  });
});
