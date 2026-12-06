'use strict';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { startTestServer } = require('../helpers');
const { MOCK_USERS } = require('../fixtures/mock-data');

/** GET через node:http: fetch (undici) сам добавляет Cache-Control: no-cache к условным запросам и ломает проверку 304. */
function rawGet(url, headers = {}) {
  return new Promise((resolve, reject) => {
    http.get(url, { headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() }));
    }).on('error', reject);
  });
}

const V1 = '/api/v1';
const DAY = '2026-09-22'; // «сейчас» в тестах — понедельник 21.09.2026 09:00

describe('MeetRoom API v1 — расширения второго этапа', () => {
  let srv; let admin; let alice; let bob; let carol; let ids = {};

  const register = async (email, name) => {
    const r = await srv.request('POST', `${V1}/auth/register`, { body: { email, name, password: 'Password1' } });
    return { token: r.body.token, id: r.body.user.id };
  };

  before(async () => {
    srv = await startTestServer({ overrides: { metricsToken: 'metrics-secret-token', corsOrigins: ['https://ui.corp.ru'] } });
    const a = await srv.request('POST', `${V1}/auth/login`, { body: { email: srv.config.adminEmail, password: srv.config.adminPassword } });
    admin = { token: a.body.token };
    const mockUsers = [];
    for (const { email, name } of MOCK_USERS) {
      mockUsers.push(await register(email, name));
    }
    [alice, bob, carol] = mockUsers;
    const rooms = await srv.request('GET', `${V1}/rooms?limit=100`);
    ids = Object.fromEntries(rooms.body.rooms.map((r) => [r.name, r.id]));
  });
  after(() => srv.close());

  describe('Комнаты: фильтры, сортировка, пагинация', () => {
    it('возвращает оборудование и блок page с X-Total-Count', async () => {
      const res = await srv.request('GET', `${V1}/rooms`);
      assert.equal(res.status, 200);
      assert.equal(res.body.page.total, 4);
      assert.equal(res.headers.get('x-total-count'), '4');
      const beta = res.body.rooms.find((r) => r.name === 'Бета');
      assert.deepEqual(beta.equipment.map((e) => e.code).sort(), ['projector', 'whiteboard']);
      assert.equal(beta.hasProjector, true);
    });

    it('пагинация: limit/offset и Link rel=next/prev', async () => {
      const p1 = await srv.request('GET', `${V1}/rooms?limit=2&sort=capacity`);
      assert.deepEqual(p1.body.rooms.map((r) => r.name), ['Альфа', 'Бета']);
      assert.match(p1.headers.get('link'), /rel="next"/);
      assert.doesNotMatch(p1.headers.get('link'), /rel="prev"/);
      const p2 = await srv.request('GET', `${V1}/rooms?limit=2&offset=2&sort=capacity`);
      assert.deepEqual(p2.body.rooms.map((r) => r.name), ['Гамма', 'Дельта']);
      assert.match(p2.headers.get('link'), /rel="prev"/);
    });

    it('сортировка по убыванию и по нескольким полям', async () => {
      const res = await srv.request('GET', `${V1}/rooms?sort=-capacity`);
      assert.deepEqual(res.body.rooms.map((r) => r.capacity), [20, 12, 8, 4]);
    });

    it('сортировка по полю вне белого списка отклоняется (защита от SQL-инъекции)', async () => {
      const res = await srv.request('GET', `${V1}/rooms?sort=${encodeURIComponent('capacity; DROP TABLE rooms')}`);
      assert.equal(res.status, 400);
      assert.ok(res.body.error.details.allowed.includes('capacity'));
    });

    it('limit вне диапазона — 400', async () => {
      assert.equal((await srv.request('GET', `${V1}/rooms?limit=1000`)).status, 400);
      assert.equal((await srv.request('GET', `${V1}/rooms?offset=-1`)).status, 400);
    });

    it('фильтр по оборудованию: комната должна иметь всё перечисленное', async () => {
      const res = await srv.request('GET', `${V1}/rooms?equipment=projector,vc`);
      assert.deepEqual(res.body.rooms.map((r) => r.name).sort(), ['Гамма', 'Дельта']);
      const none = await srv.request('GET', `${V1}/rooms?equipment=phone,vc`);
      assert.equal(none.body.page.total, 0);
    });

    it('некорректный код оборудования — 400', async () => {
      assert.equal((await srv.request('GET', `${V1}/rooms?equipment=${encodeURIComponent("x'; --")}`)).status, 400);
    });

    it('поиск q по названию/описанию; «%» и «_» не работают как шаблоны', async () => {
      assert.deepEqual((await srv.request('GET', `${V1}/rooms?q=${encodeURIComponent('КОНФЕРЕНЦ')}`)).body.rooms.map((r) => r.name), ['Альфа', 'Гамма', 'Дельта'],
        'регистр кириллицы не важен; найдены «Конференц-зал» в описании, «Конференц-телефон» и «Видеоконференцсвязь» в оборудовании');
      assert.equal((await srv.request('GET', `${V1}/rooms?q=%25`)).body.page.total, 0);
      // поиск учитывает и оборудование: у «Гаммы» и «Дельты» слова «проектор» нет в описании, но проектор есть
      const projector = (await srv.request('GET', `${V1}/rooms?q=${encodeURIComponent('ПРОЕКТОР')}`)).body.rooms.map((r) => r.name);
      for (const name of ['Бета', 'Гамма', 'Дельта']) assert.ok(projector.includes(name), `${name}: ${projector}`);
    });

    it('фильтр по этажу и вместимости комбинируется', async () => {
      const res = await srv.request('GET', `${V1}/rooms?floor=3&minCapacity=15`);
      assert.deepEqual(res.body.rooms.map((r) => r.name), ['Дельта']);
    });

    it('старый параметр projector=true работает как equipment=projector', async () => {
      const res = await srv.request('GET', `${V1}/rooms?projector=true`);
      assert.equal(res.body.page.total, 3);
    });
  });

  describe('Условные запросы и оптимистическая блокировка', () => {
    it('GET /rooms/:id отдаёт ETag, повторный запрос с If-None-Match — 304', async () => {
      const first = await rawGet(`${srv.base}${V1}/rooms/${ids['Бета']}`);
      const etag = first.headers.etag;
      assert.match(etag, /^W\/"room-\d+-v\d+"$/);
      const second = await rawGet(`${srv.base}${V1}/rooms/${ids['Бета']}`, { 'If-None-Match': etag });
      assert.equal(second.status, 304);
      assert.equal(second.body, '', 'тело не передаётся');
      const stale = await rawGet(`${srv.base}${V1}/rooms/${ids['Бета']}`, { 'If-None-Match': 'W/"room-0-v0"' });
      assert.equal(stale.status, 200);
    });

    it('PATCH с устаревшим If-Match — 412, с актуальным — 200 и новая версия', async () => {
      const get = await fetch(`${srv.base}${V1}/rooms/${ids['Альфа']}`);
      const etag = get.headers.get('etag');
      await get.arrayBuffer();
      const hdr = { 'Content-Type': 'application/json', Authorization: `Bearer ${admin.token}` };

      const ok = await fetch(`${srv.base}${V1}/rooms/${ids['Альфа']}`, {
        method: 'PATCH', headers: { ...hdr, 'If-Match': etag }, body: JSON.stringify({ capacity: 5 }),
      });
      assert.equal(ok.status, 200);
      assert.notEqual(ok.headers.get('etag'), etag);

      const stale = await fetch(`${srv.base}${V1}/rooms/${ids['Альфа']}`, {
        method: 'PATCH', headers: { ...hdr, 'If-Match': etag }, body: JSON.stringify({ capacity: 6 }),
      });
      assert.equal(stale.status, 412);
      assert.equal((await stale.json()).error.code, 'PRECONDITION_FAILED');
    });

    it('PUT /rooms/:id/equipment заменяет набор и меняет версию', async () => {
      const prior = (await srv.request('GET', `${V1}/rooms/${ids['Альфа']}`)).body.room;
      const res = await srv.request('PUT', `${V1}/rooms/${ids['Альфа']}/equipment`, {
        token: admin.token, body: { equipment: [{ code: 'vc' }, { code: 'screen', quantity: 2 }] },
      });
      assert.equal(res.status, 200);
      assert.deepEqual(res.body.room.equipment.map((e) => `${e.code}:${e.quantity}`).sort(), ['screen:2', 'vc:1']);
      assert.ok(res.body.room.version > prior.version);
      // кэш сброшен: список тоже видит новое оборудование
      const list = await srv.request('GET', `${V1}/rooms?equipment=screen`);
      assert.ok(list.body.rooms.some((r) => r.name === 'Альфа'));
    });

    it('счётчик комнат в справочнике оборудования обновляется сразу после назначения (кэш сбрасывается)', async () => {
      const find = async () => (await srv.request('GET', `${V1}/equipment`)).body.equipment.find((e) => e.code === 'whiteboard');
      const prior = (await find()).roomsCount;
      await srv.request('PUT', `${V1}/rooms/${ids['Дельта']}/equipment`, { token: admin.token, body: { equipment: [{ code: 'projector' }] } }); // убираем доску у «Дельты»
      assert.equal((await find()).roomsCount, prior - 1);
      await srv.request('PUT', `${V1}/rooms/${ids['Дельта']}/equipment`, { token: admin.token, body: { equipment: [{ code: 'projector' }, { code: 'whiteboard' }] } });
      assert.equal((await find()).roomsCount, prior);
    });

    it('неизвестное и дублирующееся оборудование — 400', async () => {
      const bad = await srv.request('PUT', `${V1}/rooms/${ids['Альфа']}/equipment`, { token: admin.token, body: { equipment: [{ code: 'laser' }] } });
      assert.equal(bad.status, 400);
      const dup = await srv.request('PUT', `${V1}/rooms/${ids['Альфа']}/equipment`, { token: admin.token, body: { equipment: [{ code: 'vc' }, { code: 'vc' }] } });
      assert.equal(dup.status, 400);
    });

    it('изменять оборудование может только администратор', async () => {
      const res = await srv.request('PUT', `${V1}/rooms/${ids['Альфа']}/equipment`, { token: alice.token, body: { equipment: [] } });
      assert.equal(res.status, 403);
    });
  });

  describe('Справочник оборудования', () => {
    it('создание, дубль → 409, удаление используемого → 409, неиспользуемого → 204', async () => {
      const created = await srv.request('POST', `${V1}/equipment`, { token: admin.token, body: { code: 'flipchart', name: 'Флипчарт' } });
      assert.equal(created.status, 201);
      const dup = await srv.request('POST', `${V1}/equipment`, { token: admin.token, body: { code: 'flipchart', name: 'Флипчарт 2' } });
      assert.equal(dup.status, 409);
      const badCode = await srv.request('POST', `${V1}/equipment`, { token: admin.token, body: { code: 'Flip Chart', name: 'Плохой' } });
      assert.equal(badCode.status, 400);
      const list = await srv.request('GET', `${V1}/equipment`);
      const projector = list.body.equipment.find((e) => e.code === 'projector');
      assert.equal(projector.roomsCount, 3);
      assert.equal((await srv.request('DELETE', `${V1}/equipment/${projector.id}`, { token: admin.token })).status, 409);
      assert.equal((await srv.request('DELETE', `${V1}/equipment/${created.body.equipment.id}`, { token: admin.token })).status, 204);
    });
  });

  describe('Служебные заголовки, версии, согласование содержимого', () => {
    it('X-Request-Id генерируется и попадает в тело ошибки; корректный входящий сохраняется', async () => {
      const res = await srv.request('GET', `${V1}/auth/me`);
      assert.equal(res.status, 401);
      assert.equal(res.body.error.requestId, res.headers.get('x-request-id'));
      const own = await fetch(`${srv.base}${V1}/auth/me`, { headers: { 'X-Request-Id': 'trace-abc-12345' } });
      assert.equal(own.headers.get('x-request-id'), 'trace-abc-12345');
      await own.arrayBuffer();
      const evil = await fetch(`${srv.base}${V1}/auth/me`, { headers: { 'X-Request-Id': 'a b\tc' } });
      assert.notEqual(evil.headers.get('x-request-id'), 'a b\tc', 'некорректный id заменяется');
      await evil.arrayBuffer();
    });

    it('старый адрес /api/* помечен как устаревший и указывает на /api/v1', async () => {
      const legacy = await srv.request('GET', '/api/rooms');
      assert.equal(legacy.status, 200);
      assert.equal(legacy.headers.get('deprecation'), 'true');
      assert.match(legacy.headers.get('link'), /<\/api\/v1\/rooms>; rel="successor-version"/);
      assert.equal((await srv.request('GET', `${V1}/rooms`)).headers.get('deprecation'), null);
    });

    it('на устаревшем адресе Link содержит и successor-version, и пагинацию (заголовки не затирают друг друга)', async () => {
      const res = await srv.request('GET', '/api/rooms?limit=1');
      const link = res.headers.get('link');
      assert.match(link, /rel="successor-version"/);
      assert.match(link, /rel="next"/);
    });

    it('не-JSON тело → 415, неприемлемый Accept → 406', async () => {
      const r415 = await fetch(`${srv.base}${V1}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: 'email=a' });
      assert.equal(r415.status, 415);
      await r415.arrayBuffer();
      const r406 = await fetch(`${srv.base}${V1}/rooms`, { headers: { Accept: 'text/html' } });
      assert.equal(r406.status, 406);
      await r406.arrayBuffer();
      const ok = await fetch(`${srv.base}${V1}/rooms`, { headers: { Accept: 'text/html, application/json;q=0.9, */*;q=0.1' } });
      assert.equal(ok.status, 200);
      await ok.arrayBuffer();
    });

    it('CORS: разрешённый источник получает заголовки, посторонний — нет; preflight → 204', async () => {
      const allowed = await fetch(`${srv.base}${V1}/rooms`, { headers: { Origin: 'https://ui.corp.ru' } });
      assert.equal(allowed.headers.get('access-control-allow-origin'), 'https://ui.corp.ru');
      await allowed.arrayBuffer();
      const foreign = await fetch(`${srv.base}${V1}/rooms`, { headers: { Origin: 'https://evil.example' } });
      assert.equal(foreign.headers.get('access-control-allow-origin'), null);
      await foreign.arrayBuffer();
      const pre = await fetch(`${srv.base}${V1}/bookings`, { method: 'OPTIONS', headers: { Origin: 'https://ui.corp.ru', 'Access-Control-Request-Method': 'POST' } });
      assert.equal(pre.status, 204);
      assert.match(pre.headers.get('access-control-allow-headers'), /Idempotency-Key/);
    });

    it('неизвестный маршрут v1 — 404 в едином формате', async () => {
      const res = await srv.request('GET', `${V1}/nothing`);
      assert.equal(res.status, 404);
      assert.equal(res.body.error.code, 'NOT_FOUND');
    });
  });

  describe('Бронирования: участники, перенос, уведомления', () => {
    let bookingId;

    it('создание с участниками: ответ содержит организатора и участников, Location', async () => {
      const res = await srv.request('POST', `${V1}/bookings`, {
        token: alice.token,
        body: { roomId: ids['Гамма'], title: 'Планёрка', start: `${DAY}T10:00`, end: `${DAY}T11:00`, participantIds: [bob.id, carol.id] },
      });
      assert.equal(res.status, 201);
      assert.equal(res.headers.get('location'), `${V1}/bookings/${res.body.booking.id}`);
      assert.deepEqual(res.body.booking.participants.map((p) => p.name).sort(), ['Боб Петров', 'Кэрол Сидорова']);
      assert.equal(res.body.booking.isOrganizer, true);
      bookingId = res.body.booking.id;
    });

    it('приглашённые получают уведомления, счётчик непрочитанных растёт', async () => {
      const res = await srv.request('GET', `${V1}/notifications`, { token: bob.token });
      assert.equal(res.body.unread, 1);
      assert.equal(res.body.notifications[0].type, 'booking_invited');
      assert.match(res.body.notifications[0].message, /Алиса Иванова приглашает/);
      assert.equal((await srv.request('GET', `${V1}/notifications`, { token: alice.token })).body.unread, 0, 'организатор себе не пишет');
    });

    it('участник видит встречу в «приглашениях» и может открыть бронь; посторонний — нет', async () => {
      const inv = await srv.request('GET', `${V1}/bookings/invitations`, { token: bob.token });
      assert.equal(inv.body.bookings.length, 1);
      assert.equal(inv.body.bookings[0].organizer.name, 'Алиса Иванова');
      assert.equal((await srv.request('GET', `${V1}/bookings/${bookingId}`, { token: bob.token })).status, 200);
      const stranger = await register('dave@corp.ru', 'Дэйв');
      assert.equal((await srv.request('GET', `${V1}/bookings/${bookingId}`, { token: stranger.token })).status, 403);
    });

    it('валидация участников: дубли, организатор, несуществующий, превышение вместимости', async () => {
      const mk = (participantIds, room = 'Альфа') => srv.request('POST', `${V1}/bookings`, {
        token: bob.token, body: { roomId: ids[room], title: 'T', start: `${DAY}T15:00`, end: `${DAY}T16:00`, participantIds },
      });
      assert.equal((await mk([carol.id, carol.id])).status, 400);
      assert.equal((await mk([bob.id])).status, 400);
      assert.equal((await mk([99999])).status, 400);
      assert.equal((await mk(['x'])).status, 400);
      // вместимость: комната на 2 места, организатор + 2 приглашённых = 3
      const tiny = await srv.request('POST', `${V1}/rooms`, { token: admin.token, body: { name: 'Мини', capacity: 2, floor: 1 } });
      const over = await srv.request('POST', `${V1}/bookings`, {
        token: bob.token, body: { roomId: tiny.body.room.id, title: 'T', start: `${DAY}T15:00`, end: `${DAY}T16:00`, participantIds: [alice.id, carol.id] },
      });
      assert.equal(over.status, 400);
      assert.match(over.body.error.message, /Вместимость комнаты «Мини» — 2/);
      const fits = await srv.request('POST', `${V1}/bookings`, {
        token: bob.token, body: { roomId: tiny.body.room.id, title: 'T', start: `${DAY}T15:00`, end: `${DAY}T16:00`, participantIds: [alice.id] },
      });
      assert.equal(fits.status, 201);
      assert.equal((await srv.request('DELETE', `${V1}/bookings/${fits.body.booking.id}`, { token: bob.token })).status, 204);
    });

    it('перенос брони: участники получают уведомление, расписание обновляется', async () => {
      const res = await srv.request('PATCH', `${V1}/bookings/${bookingId}`, {
        token: alice.token, body: { start: `${DAY}T12:00`, end: `${DAY}T13:00` },
      });
      assert.equal(res.status, 200);
      assert.equal(res.body.booking.start, `${DAY} 12:00`);
      const n = await srv.request('GET', `${V1}/notifications?unread=true`, { token: carol.token });
      assert.ok(n.body.notifications.some((x) => x.type === 'booking_rescheduled' && /12:00–13:00/.test(x.message)));
      const sch = await srv.request('GET', `${V1}/rooms/${ids['Гамма']}/schedule?date=${DAY}`, { token: alice.token });
      assert.deepEqual(sch.body.bookings.map((b) => b.start), [`${DAY} 12:00`]);
    });

    it('перенос на занятое время — 409, а на своё же текущее время конфликта нет', async () => {
      const other = await srv.request('POST', `${V1}/bookings`, {
        token: bob.token, body: { roomId: ids['Гамма'], title: 'Другая', start: `${DAY}T14:00`, end: `${DAY}T15:00` },
      });
      assert.equal(other.status, 201);
      const clash = await srv.request('PATCH', `${V1}/bookings/${other.body.booking.id}`, {
        token: bob.token, body: { start: `${DAY}T12:30`, end: `${DAY}T13:30` },
      });
      assert.equal(clash.status, 409);
      const self = await srv.request('PATCH', `${V1}/bookings/${bookingId}`, { token: alice.token, body: { title: 'Планёрка 2.0' } });
      assert.equal(self.status, 200);
      assert.equal(self.body.booking.title, 'Планёрка 2.0');
    });

    it('чужую бронь менять нельзя (403), администратор может', async () => {
      assert.equal((await srv.request('PATCH', `${V1}/bookings/${bookingId}`, { token: bob.token, body: { title: 'Взлом' } })).status, 403);
      assert.equal((await srv.request('PATCH', `${V1}/bookings/${bookingId}`, { token: admin.token, body: { title: 'От админа' } })).status, 200);
    });

    it('PATCH без полей и с некорректным временем — 400', async () => {
      assert.equal((await srv.request('PATCH', `${V1}/bookings/${bookingId}`, { token: alice.token, body: {} })).status, 400);
      assert.equal((await srv.request('PATCH', `${V1}/bookings/${bookingId}`, { token: alice.token, body: { start: `${DAY}T06:00`, end: `${DAY}T07:00` } })).status, 400);
    });

    it('замена списка участников уведомляет только новых', async () => {
      const dave = await register('erin@corp.ru', 'Эрин');
      const res = await srv.request('PATCH', `${V1}/bookings/${bookingId}`, { token: alice.token, body: { participantIds: [bob.id, dave.id] } });
      assert.equal(res.status, 200);
      assert.deepEqual(res.body.booking.participants.map((p) => p.id).sort(), [bob.id, dave.id].sort());
      const bobN = await srv.request('GET', `${V1}/notifications`, { token: bob.token });
      assert.equal(bobN.body.notifications.filter((n) => n.type === 'booking_invited').length, 1, 'Боб повторно не приглашается');
      assert.equal((await srv.request('GET', `${V1}/notifications`, { token: dave.token })).body.unread, 1);
    });

    it('отмена брони уведомляет участников', async () => {
      assert.equal((await srv.request('DELETE', `${V1}/bookings/${bookingId}`, { token: alice.token })).status, 204);
      const n = await srv.request('GET', `${V1}/notifications`, { token: bob.token });
      assert.equal(n.body.notifications[0].type, 'booking_cancelled');
      assert.equal((await srv.request('PATCH', `${V1}/bookings/${bookingId}`, { token: alice.token, body: { title: 'x' } })).status, 400, 'отменённую менять нельзя');
    });
  });

  describe('Уведомления', () => {
    it('пометка прочитанным и «прочитать все»; чужое уведомление выглядит как несуществующее', async () => {
      const list = await srv.request('GET', `${V1}/notifications`, { token: bob.token });
      const first = list.body.notifications[0];
      const read = await srv.request('PATCH', `${V1}/notifications/${first.id}`, { token: bob.token, body: { isRead: true } });
      assert.equal(read.body.notification.isRead, true);
      assert.equal((await srv.request('PATCH', `${V1}/notifications/${first.id}`, { token: carol.token, body: { isRead: true } })).status, 404);
      assert.equal((await srv.request('PATCH', `${V1}/notifications/${first.id}`, { token: bob.token, body: { isRead: false } })).status, 400);
      const all = await srv.request('POST', `${V1}/notifications/read-all`, { token: bob.token, body: {} });
      assert.equal(all.status, 200);
      assert.equal((await srv.request('GET', `${V1}/notifications`, { token: bob.token })).body.unread, 0);
    });

    it('требуется авторизация', async () => {
      assert.equal((await srv.request('GET', `${V1}/notifications`)).status, 401);
    });
  });

  describe('Идемпотентность POST /bookings', () => {
    const body = (extra = {}) => ({ roomId: undefined, title: 'Идемпотентная', start: `${DAY}T17:00`, end: `${DAY}T18:00`, ...extra });
    const post = (key, b) => fetch(`${srv.base}${V1}/bookings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${carol.token}`, ...(key && { 'Idempotency-Key': key }) },
      body: JSON.stringify(b),
    });

    it('повтор с тем же ключом возвращает тот же ответ без второй брони', async () => {
      const b = body({ roomId: ids['Дельта'] });
      const first = await post('key-12345678', b);
      assert.equal(first.status, 201);
      const firstBody = await first.json();
      const second = await post('key-12345678', b);
      assert.equal(second.status, 201);
      assert.equal(second.headers.get('idempotent-replay'), 'true');
      assert.deepEqual(await second.json(), firstBody);
      const my = await srv.request('GET', `${V1}/bookings/my`, { token: carol.token });
      assert.equal(my.body.bookings.filter((x) => x.title === 'Идемпотентная').length, 1);
    });

    it('тот же ключ с другим телом — 422', async () => {
      const res = await post('key-12345678', body({ roomId: ids['Дельта'], title: 'Другое' }));
      assert.equal(res.status, 422);
      assert.equal((await res.json()).error.code, 'IDEMPOTENCY_KEY_REUSED');
    });

    it('без ключа повтор даёт конфликт (поведение v1.0 сохранено); неверный формат ключа — 400', async () => {
      const dup = await post(null, body({ roomId: ids['Дельта'] }));
      assert.equal(dup.status, 409);
      await dup.arrayBuffer();
      const bad = await post('short', body({ roomId: ids['Дельта'] }));
      assert.equal(bad.status, 400);
      await bad.arrayBuffer();
    });

    it('ошибочный ответ (4xx) не запоминается: после исправления тот же ключ работает', async () => {
      const wrong = await post('key-error-1', body({ roomId: 99999 }));
      assert.equal(wrong.status, 404);
      await wrong.arrayBuffer();
      const fixed = await post('key-error-1', body({ roomId: ids['Бета'] }));
      assert.equal(fixed.status, 201);
      await fixed.arrayBuffer();
    });
  });

  describe('Справочник пользователей', () => {
    it('поиск возвращает только id и имя, без себя; короткий запрос отклоняется', async () => {
      const res = await srv.request('GET', `${V1}/users?q=${encodeURIComponent('бо')}`, { token: alice.token });
      assert.equal(res.status, 200);
      assert.deepEqual(Object.keys(res.body.users[0]).sort(), ['id', 'name']);
      assert.ok(res.body.users.some((u) => u.name === 'Боб Петров'));
      const self = await srv.request('GET', `${V1}/users?q=${encodeURIComponent('Алиса')}`, { token: alice.token });
      assert.equal(self.body.users.length, 0);
      assert.equal((await srv.request('GET', `${V1}/users?q=a`, { token: alice.token })).status, 400);
      assert.equal((await srv.request('GET', `${V1}/users?q=%25%25`, { token: alice.token })).body.users.length, 0);
      assert.equal((await srv.request('GET', `${V1}/users?q=ab`)).status, 401);
    });
  });

  describe('Эксплуатация: health, ready, metrics, admin/db', () => {
    it('/api/health и /api/ready', async () => {
      assert.equal((await srv.request('GET', '/api/health')).body.status, 'ok');
      const ready = await srv.request('GET', '/api/ready');
      assert.equal(ready.status, 200);
      assert.ok(ready.body.schemaVersion >= 6);
    });

    it('/metrics: без токена 401, с токеном сборщика и с JWT админа — текст Prometheus', async () => {
      assert.equal((await srv.request('GET', '/metrics')).status, 401);
      const wrong = await fetch(`${srv.base}/metrics`, { headers: { Authorization: 'Bearer wrong-token' } });
      assert.equal(wrong.status, 403);
      await wrong.arrayBuffer();
      const asUser = await fetch(`${srv.base}/metrics`, { headers: { Authorization: `Bearer ${alice.token}` } });
      assert.equal(asUser.status, 403, 'обычный пользователь метрики не видит');
      await asUser.arrayBuffer();
      for (const token of ['metrics-secret-token', admin.token]) {
        const res = await fetch(`${srv.base}/metrics`, { headers: { Authorization: `Bearer ${token}` } });
        assert.equal(res.status, 200);
        const text = await res.text();
        assert.match(text, /# TYPE http_requests_total counter/);
        assert.match(text, /http_requests_total\{method="GET",route="\/api\/v1\/rooms",status="200"\} \d+/);
        assert.match(text, /http_request_duration_seconds_bucket\{method="GET",route="\/api\/v1\/rooms",le="0.05"\} \d+/);
        assert.match(text, /meetroom_bookings_active \d+/);
        assert.match(text, /meetroom_schema_version 9/);
        assert.doesNotMatch(text, /route="\/api\/v1\/rooms\/\d+"/, 'в метках шаблон маршрута, а не конкретный id');
      }
    });

    it('/api/v1/admin/db доступен только администратору', async () => {
      assert.equal((await srv.request('GET', `${V1}/admin/db`, { token: alice.token })).status, 403);
      const res = await srv.request('GET', `${V1}/admin/db`, { token: admin.token });
      assert.equal(res.status, 200);
      assert.equal(res.body.schemaVersion, res.body.migrations.at(-1).version);
      assert.ok(res.body.rows.users >= 4);
      assert.equal(res.body.retention.auditDays, 180);
    });

    it('журнал аудита постраничный', async () => {
      const res = await srv.request('GET', `${V1}/admin/audit?limit=2`, { token: admin.token });
      assert.equal(res.body.events.length, 2);
      assert.ok(res.body.page.total > 2);
    });
  });
});
