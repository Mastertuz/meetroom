'use strict';

// ПР18: еженедельные серии броней; ПР29–30: активность и обратная связь.
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { startTestServer } = require('../helpers');

const V1 = '/api/v1';
const register = async (srv, email, name, headers) => (await srv.request('POST', `${V1}/auth/register`, { body: { email, name, password: 'Password123' }, headers })).body;
const asAdmin = async (srv) => (await srv.request('POST', `${V1}/auth/login`, { body: { email: srv.config.adminEmail, password: srv.config.adminPassword } })).body;

describe('Еженедельные серии', () => {
  let srv; let anna; let boris;
  const body = (over = {}) => ({ roomId: 2, title: 'Планёрка', start: '2026-09-22T10:00', end: '2026-09-22T11:00', weeks: 3, ...over });
  beforeEach(async () => {
    srv = await startTestServer();
    anna = await register(srv, 'anna@mock.test', 'Анна Серова');
    boris = await register(srv, 'boris@mock.test', 'Борис Котов');
  });
  const create = (over, token = anna.token, headers) => srv.request('POST', `${V1}/bookings/series`, { token, body: body(over), headers });
  const count = () => srv.db.prepare(`SELECT COUNT(*) AS n FROM bookings WHERE status = 'active'`).get().n;
  const teardown = () => srv.close();

  it('создаёт брони на тот же день недели с шагом 7 дней', async () => {
    const res = await create({ participantIds: [boris.user.id] });
    assert.equal(res.status, 201);
    assert.deepEqual(res.body.bookings.map((b) => b.start), ['2026-09-22 10:00', '2026-09-29 10:00', '2026-10-06 10:00']);
    assert.ok(res.body.bookings.every((b) => b.seriesId === res.body.seriesId));
    const inv = await srv.request('GET', `${V1}/bookings/invitations`, { token: boris.token });
    assert.equal(inv.body.page.total, 3);
    await teardown();
  });

  it('всё или ничего: при одной занятой дате не создаётся ни одной брони, занятые даты перечислены', async () => {
    await srv.request('POST', `${V1}/bookings`, { token: boris.token, body: { roomId: 2, title: 'Занято', start: '2026-09-29T10:30', end: '2026-09-29T11:30' } });
    const res = await create();
    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, 'SERIES_OVERLAP');
    assert.deepEqual(res.body.error.details.busyDates, ['2026-09-29']);
    assert.equal(count(), 1);
    assert.equal(srv.db.prepare('SELECT COUNT(*) AS n FROM booking_series').get().n, 0);
    await teardown();
  });

  it('квота: серия не обходит правило «не больше 5 предстоящих броней»', async () => {
    for (const h of [12, 13, 14]) await srv.request('POST', `${V1}/bookings`, { token: anna.token, body: { roomId: 1, title: 'Т', start: `2026-09-22T${h}:00`, end: `2026-09-22T${h}:30` } });
    assert.equal((await create({ weeks: 3 })).status, 400);
    assert.equal((await create({ weeks: 2 })).status, 201);
    await teardown();
  });

  it('горизонт 30 дней: последняя дата вне горизонта — серия не создаётся', async () => {
    assert.equal((await create({ weeks: 5, start: '2026-09-25T10:00', end: '2026-09-25T11:00' })).status, 400);
    assert.equal((await create({ weeks: 5 })).status, 201);
    await teardown();
  });

  it('weeks вне 2–5 и повтор с тем же Idempotency-Key', async () => {
    for (const weeks of [1, 6, '3x', null]) assert.equal((await create({ weeks })).status, 400);
    const key = { 'Idempotency-Key': 'series-key-0001' };
    const a = await create({}, anna.token, key);
    const b = await create({}, anna.token, key);
    assert.equal(b.body.seriesId, a.body.seriesId);
    assert.equal(b.headers.get('idempotent-replay'), 'true');
    assert.equal(count(), 3);
    await teardown();
  });

  it('отмена серии: только будущие встречи, только владелец или администратор', async () => {
    const { seriesId } = (await create({ participantIds: [boris.user.id] })).body;
    assert.equal((await srv.request('DELETE', `${V1}/bookings/series/${seriesId}`, { token: boris.token })).status, 403);
    assert.equal((await srv.request('DELETE', `${V1}/bookings/series/999`, { token: anna.token })).status, 404);
    srv.advance(2 * 86400); // первая встреча уже прошла
    const res = await srv.request('DELETE', `${V1}/bookings/series/${seriesId}`, { token: anna.token });
    assert.deepEqual(res.body, { cancelled: 2 });
    assert.equal(count(), 1);
    const notes = (await srv.request('GET', `${V1}/notifications`, { token: boris.token })).body.notifications;
    assert.equal(notes.filter((n) => n.type === 'booking_cancelled').length, 2);
    await teardown();
  });

  it('администратор может отменить чужую серию', async () => {
    const { seriesId } = (await create()).body;
    const admin = await asAdmin(srv);
    assert.deepEqual((await srv.request('DELETE', `${V1}/bookings/series/${seriesId}`, { token: admin.token })).body, { cancelled: 3 });
    await teardown();
  });
});

describe('Активность пользователей', () => {
  let srv; let admin;
  const PHONE = { 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) Mobile/15E148 Safari/604.1' };
  before(async () => { srv = await startTestServer(); admin = await asAdmin(srv); });
  after(() => srv.close());
  const track = (token, event, headers) => srv.request('POST', `${V1}/activity`, { token, body: { event }, headers });
  const report = async (q = '') => (await srv.request('GET', `${V1}/admin/activity${q}`, { token: admin.token })).body;

  it('действия попадают в отчёт: воронка, устройства, события', async () => {
    const u = await register(srv, 'act@mock.test', 'Алла Активная', PHONE);
    await track(u.token, 'app.open', PHONE);
    await srv.request('GET', `${V1}/rooms`, { token: u.token, headers: PHONE });
    await track(u.token, 'view.booking_dialog', PHONE);
    await srv.request('POST', `${V1}/bookings`, { token: u.token, headers: PHONE, body: { roomId: 1, title: 'Т', start: '2026-09-22T10:00', end: '2026-09-22T11:00' } });
    const r = await report();
    assert.deepEqual(r.funnel, { opened: 2, searched: 1, choseRoom: 1, booked: 1 }); // вторая сессия — вход администратора
    assert.equal(r.devices.find((d) => d.device === 'mobile').sessions, 1);
    assert.equal(r.byEvent.find((e) => e.event === 'booking.created').events, 1);
    assert.equal(r.totals.visitors, 2);
  });

  it('регресс Д-04: серия встреч засчитывается в воронке как бронирование', async () => {
    const one = await startTestServer();
    const u = await register(one, 'ser@mock.test', 'Софья Серийная');
    await one.request('GET', `${V1}/rooms`, { token: u.token });
    await one.request('POST', `${V1}/activity`, { token: u.token, body: { event: 'view.booking_dialog' } });
    await one.request('POST', `${V1}/bookings/series`, { token: u.token, body: { roomId: 1, title: 'Т', start: '2026-09-22T10:00', end: '2026-09-22T11:00', weeks: 2 } });
    assert.equal(one.ctx.services.activity.report(1).funnel.booked, 1);
    await one.close();
  });

  it('в журнале нет персональных данных: ни id, ни адреса, ни User-Agent', async () => {
    const columns = srv.db.prepare(`SELECT name FROM pragma_table_info('activity_events')`).all().map((c) => c.name);
    assert.deepEqual(columns, ['id', 'visitor', 'session', 'event', 'device', 'created_at']);
    const dump = JSON.stringify(srv.db.prepare('SELECT visitor, session, event FROM activity_events').all());
    assert.doesNotMatch(dump, /mock\.test|iPhone|127\.0\.0\.1/);
  });

  it('псевдоним меняется каждый месяц: действия за разные месяцы не связать', async () => {
    const { activity } = srv.ctx.services;
    const actor = { user: { id: 77 }, sessionId: 's-1', device: 'desktop' };
    activity.record(actor, 'view.rooms');
    srv.advance(31 * 86400);
    activity.record(actor, 'view.rooms');
    activity.flush();
    const rows = srv.db.prepare('SELECT visitor, session FROM activity_events ORDER BY id DESC LIMIT 2').all();
    assert.notEqual(rows[0].visitor, rows[1].visitor);
    srv.advance(-31 * 86400);
  });

  it('DNT и Global Privacy Control отключают сбор', async () => {
    const u = await register(srv, 'dnt@mock.test', 'Денис Тихий', { DNT: '1' });
    assert.equal((await track(u.token, 'view.rooms', { DNT: '1' })).body.recorded, false);
    assert.equal((await track(u.token, 'view.rooms', { 'Sec-GPC': '1' })).body.recorded, false);
    assert.equal((await track(u.token, 'view.rooms')).body.recorded, true);
  });

  it('произвольное событие и аноним отклоняются, период ограничен', async () => {
    assert.equal((await track(admin.token, 'hack.event')).status, 400);
    assert.equal((await track(undefined, 'view.rooms')).status, 401);
    assert.equal((await srv.request('GET', `${V1}/admin/activity?days=365`, { token: admin.token })).status, 400);
    assert.equal((await report('?days=1')).period.days, 1);
  });

  it('переполнение буфера не роняет приложение: лишние события отбрасываются и считаются', async () => {
    const small = await startTestServer({ overrides: { activityBufferMax: 2 } });
    const actor = { user: { id: 1 }, sessionId: 's', device: 'desktop' };
    assert.deepEqual([1, 2, 3].map(() => small.ctx.services.activity.record(actor, 'view.rooms')), [true, true, false]);
    assert.equal(small.ctx.services.activity.report(1).dropped, 1);
    await small.close();
  });

  it('сбор можно выключить настройкой', async () => {
    const off = await startTestServer({ overrides: { activityEnabled: false } });
    assert.equal(off.ctx.services.activity.record({ user: { id: 1 }, sessionId: 's', device: 'desktop' }, 'view.rooms'), false);
    await off.close();
  });
});

describe('Обратная связь', () => {
  let srv; let admin; let u;
  before(async () => {
    srv = await startTestServer({ overrides: { feedbackMaxPerHour: 6 } });
    admin = await asAdmin(srv);
    u = await register(srv, 'fb@mock.test', 'Фёдор Отзывчивый');
  });
  after(() => srv.close());
  const send = (body) => srv.request('POST', `${V1}/feedback`, { token: u.token, body });

  it('проверка полей', async () => {
    const good = { rating: 4, category: 'idea', message: 'Добавьте поиск по этажу' };
    for (const bad of [{ rating: 0 }, { rating: 6 }, { category: 'spam' }, { message: 'a' }]) assert.equal((await send({ ...good, ...bad })).status, 400);
    assert.equal((await send(good)).status, 201);
  });

  it('администратор видит сводку, отвечает, автор получает уведомление и видит ответ', async () => {
    const id = (await send({ rating: 2, category: 'bug', message: 'Не открывается расписание' })).body.feedback.id;
    const list = (await srv.request('GET', `${V1}/admin/feedback?status=new`, { token: admin.token })).body;
    assert.deepEqual([list.summary.total, list.summary.average, list.summary.csat, list.summary.unprocessed], [2, 3, 50, 2]);
    assert.equal(list.feedback[0].author, 'Фёдор Отзывчивый');
    const res = await srv.request('PATCH', `${V1}/admin/feedback/${id}`, { token: admin.token, body: { status: 'done', reply: 'Исправлено в 3.0.1' } });
    assert.equal(res.body.feedback.status, 'done');
    const note = (await srv.request('GET', `${V1}/notifications`, { token: u.token })).body.notifications[0];
    assert.deepEqual([note.type, note.message], ['feedback_reply', 'Ответ на ваш отзыв: Исправлено в 3.0.1']);
    assert.equal((await srv.request('GET', `${V1}/feedback/my`, { token: u.token })).body.feedback[0].reply, 'Исправлено в 3.0.1');
  });

  it('права и ошибки', async () => {
    const patch = (id, body, token) => srv.request('PATCH', `${V1}/admin/feedback/${id}`, { token, body });
    assert.equal((await patch(1, { status: 'done' }, u.token)).status, 403);
    assert.equal((await patch(1, { status: 'x' }, admin.token)).status, 400);
    assert.equal((await patch(999, { status: 'done' }, admin.token)).status, 404);
    assert.equal((await srv.request('GET', `${V1}/admin/feedback?status=zzz`, { token: admin.token })).status, 400);
  });

  it('ограничение частоты: не более заданного числа отзывов в час', async () => {
    const codes = [];
    for (let i = 0; i < 4; i++) codes.push((await send({ rating: 5, category: 'other', message: 'Спасибо, всё хорошо' })).status);
    assert.equal(codes.at(-1), 429);
  });
});
