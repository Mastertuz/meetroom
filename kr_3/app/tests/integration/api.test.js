'use strict';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startTestServer } = require('../helpers');

// «Сейчас» в тестах — понедельник 21.09.2026 09:00; бронируем на вторник 22.09.
const DAY = '2026-09-22';

describe('MeetRoom API — интеграционные тесты', () => {
  let srv; let adminToken; let aliceToken; let bobToken;

  before(async () => {
    srv = await startTestServer();
    const admin = await srv.request('POST', '/api/auth/login', {
      body: { email: srv.config.adminEmail, password: srv.config.adminPassword },
    });
    adminToken = admin.body.token;
  });
  after(() => srv.close());

  describe('Аутентификация', () => {
    it('регистрация нового пользователя возвращает токен, роль всегда user', async () => {
      const res = await srv.request('POST', '/api/auth/register', {
        body: { email: 'alice@corp.ru', name: 'Алиса', password: 'Password1', role: 'admin' },
      });
      assert.equal(res.status, 201);
      assert.equal(res.body.user.role, 'user', 'поле role из запроса игнорируется');
      assert.equal('password_hash' in res.body.user, false);
      aliceToken = res.body.token;

      const bob = await srv.request('POST', '/api/auth/register', {
        body: { email: 'bob@corp.ru', name: 'Боб', password: 'Password2' },
      });
      bobToken = bob.body.token;
    });

    it('повторная регистрация того же email (без учёта регистра) — 409', async () => {
      const res = await srv.request('POST', '/api/auth/register', {
        body: { email: 'ALICE@corp.ru', name: 'Алиса 2', password: 'Password1' },
      });
      assert.equal(res.status, 409);
    });

    it('слабый пароль — 400', async () => {
      const res = await srv.request('POST', '/api/auth/register', {
        body: { email: 'weak@corp.ru', name: 'Слабый', password: '123' },
      });
      assert.equal(res.status, 400);
      assert.equal(res.body.error.code, 'VALIDATION_ERROR');
    });

    it('неверный пароль и несуществующий email дают одинаковый ответ 401', async () => {
      const a = await srv.request('POST', '/api/auth/login', { body: { email: 'alice@corp.ru', password: 'wrong-pass1' } });
      const b = await srv.request('POST', '/api/auth/login', { body: { email: 'nobody@corp.ru', password: 'wrong-pass1' } });
      assert.equal(a.status, 401);
      assert.equal(b.status, 401);
      // requestId уникален для каждого запроса, остальное содержимое ошибки должно совпадать
      const strip = ({ error: { requestId: _id, ...rest } }) => rest;
      assert.deepEqual(strip(a.body), strip(b.body));
    });

    it('/me без токена — 401, с токеном — профиль', async () => {
      assert.equal((await srv.request('GET', '/api/auth/me')).status, 401);
      const me = await srv.request('GET', '/api/auth/me', { token: aliceToken });
      assert.equal(me.body.user.email, 'alice@corp.ru');
    });

    it('поддельный токен не принимается', async () => {
      const res = await srv.request('GET', '/api/auth/me', { token: `${aliceToken.slice(0, -2)}xx` });
      assert.equal(res.status, 401);
    });

    it('некорректный JSON — 400, а не 500', async () => {
      const res = await srv.request('POST', '/api/auth/login', { body: '{"email":' });
      assert.equal(res.status, 400);
      assert.equal(res.body.error.code, 'INVALID_JSON');
    });
  });

  describe('Комнаты', () => {
    it('список комнат доступен и фильтруется по вместимости и проектору', async () => {
      const all = await srv.request('GET', '/api/rooms');
      assert.equal(all.status, 200);
      assert.equal(all.body.rooms.length, 4);
      const big = await srv.request('GET', '/api/rooms?minCapacity=10&projector=true');
      assert.deepEqual(big.body.rooms.map((r) => r.name), ['Гамма', 'Дельта']);
    });

    it('обычный пользователь не может создать комнату (403)', async () => {
      const res = await srv.request('POST', '/api/rooms', {
        token: aliceToken, body: { name: 'Хакерская', capacity: 5, floor: 1 },
      });
      assert.equal(res.status, 403);
    });

    it('администратор создаёт, изменяет и удаляет комнату; кэш списка сбрасывается', async () => {
      const created = await srv.request('POST', '/api/rooms', {
        token: adminToken, body: { name: 'Эпсилон', capacity: 6, floor: 4, hasProjector: true },
      });
      assert.equal(created.status, 201);
      const id = created.body.room.id;

      let list = await srv.request('GET', '/api/rooms');
      assert.ok(list.body.rooms.some((r) => r.name === 'Эпсилон'), 'новая комната видна сразу (кэш сброшен)');

      const patched = await srv.request('PATCH', `/api/rooms/${id}`, { token: adminToken, body: { capacity: 7 } });
      assert.equal(patched.body.room.capacity, 7);

      assert.equal((await srv.request('DELETE', `/api/rooms/${id}`, { token: adminToken })).status, 204);
      list = await srv.request('GET', '/api/rooms');
      assert.ok(!list.body.rooms.some((r) => r.name === 'Эпсилон'));
      assert.equal((await srv.request('GET', `/api/rooms/${id}`)).status, 404);
    });

    it('невалидные данные комнаты — 400', async () => {
      const res = await srv.request('POST', '/api/rooms', {
        token: adminToken, body: { name: 'X', capacity: -1, floor: 1 },
      });
      assert.equal(res.status, 400);
    });

    it('SQL-инъекция в параметре не срабатывает', async () => {
      const res = await srv.request('GET', `/api/rooms?minCapacity=${encodeURIComponent('1 OR 1=1')}`);
      assert.equal(res.status, 400);
    });
  });

  describe('Бронирования', () => {
    let bookingId;

    it('бронирование без авторизации — 401', async () => {
      const res = await srv.request('POST', '/api/bookings', {
        body: { roomId: 2, title: 'Тест', start: `${DAY}T10:00`, end: `${DAY}T11:00` },
      });
      assert.equal(res.status, 401);
    });

    it('успешное бронирование', async () => {
      const res = await srv.request('POST', '/api/bookings', {
        token: aliceToken, body: { roomId: 2, title: 'Планёрка', start: `${DAY}T10:00`, end: `${DAY}T11:00` },
      });
      assert.equal(res.status, 201);
      assert.equal(res.body.booking.roomName, 'Бета');
      assert.equal(res.body.booking.start, `${DAY} 10:00`);
      bookingId = res.body.booking.id;
    });

    it('пересекающееся бронирование — 409 BOOKING_OVERLAP', async () => {
      const res = await srv.request('POST', '/api/bookings', {
        token: bobToken, body: { roomId: 2, title: 'Конфликт', start: `${DAY}T10:30`, end: `${DAY}T11:30` },
      });
      assert.equal(res.status, 409);
      assert.equal(res.body.error.code, 'BOOKING_OVERLAP');
    });

    it('бронь встык к существующей разрешена', async () => {
      const res = await srv.request('POST', '/api/bookings', {
        token: bobToken, body: { roomId: 2, title: 'Сразу после', start: `${DAY}T11:00`, end: `${DAY}T12:00` },
      });
      assert.equal(res.status, 201);
    });

    it('нарушение бизнес-правил — 400', async () => {
      const cases = [
        { start: `${DAY}T07:00`, end: `${DAY}T08:00` },         // до начала рабочего дня
        { start: `${DAY}T10:00`, end: `${DAY}T15:00` },         // дольше 4 часов
        { start: '2026-09-21T08:00', end: '2026-09-21T08:30' }, // в прошлом
        { start: '2026-09-26T10:00', end: '2026-09-26T11:00' }, // суббота
      ];
      for (const c of cases) {
        const res = await srv.request('POST', '/api/bookings', { token: bobToken, body: { roomId: 3, title: 'x', ...c } });
        assert.equal(res.status, 400, JSON.stringify(c));
      }
    });

    it('поиск свободных комнат исключает занятую', async () => {
      const res = await srv.request('GET', `/api/rooms?from=${DAY}T10:15&to=${DAY}T10:45`);
      assert.ok(!res.body.rooms.some((r) => r.id === 2));
      assert.ok(res.body.rooms.some((r) => r.id === 1));
    });

    it('расписание комнаты на день', async () => {
      const res = await srv.request('GET', `/api/rooms/2/schedule?date=${DAY}`, { token: aliceToken });
      assert.equal(res.status, 200);
      assert.deepEqual(res.body.bookings.map((b) => b.title), ['Планёрка', 'Сразу после']);
    });

    it('мои бронирования содержат только свои', async () => {
      const res = await srv.request('GET', '/api/bookings/my', { token: aliceToken });
      assert.deepEqual(res.body.bookings.map((b) => b.title), ['Планёрка']);
    });

    it('чужую бронь нельзя посмотреть и отменить (403)', async () => {
      assert.equal((await srv.request('GET', `/api/bookings/${bookingId}`, { token: bobToken })).status, 403);
      assert.equal((await srv.request('DELETE', `/api/bookings/${bookingId}`, { token: bobToken })).status, 403);
    });

    it('владелец отменяет бронь, слот освобождается, расписание обновляется', async () => {
      assert.equal((await srv.request('DELETE', `/api/bookings/${bookingId}`, { token: aliceToken })).status, 204);
      const schedule = await srv.request('GET', `/api/rooms/2/schedule?date=${DAY}`, { token: aliceToken });
      assert.deepEqual(schedule.body.bookings.map((b) => b.title), ['Сразу после']);
      const again = await srv.request('POST', '/api/bookings', {
        token: bobToken, body: { roomId: 2, title: 'Освободилось', start: `${DAY}T10:00`, end: `${DAY}T11:00` },
      });
      assert.equal(again.status, 201);
    });

    it('лимит предстоящих броней на пользователя', async () => {
      const results = [];
      for (let i = 0; i < 6; i++) {
        const h = String(9 + i).padStart(2, '0');
        results.push((await srv.request('POST', '/api/bookings', {
          token: aliceToken, body: { roomId: 1, title: `Встреча ${i}`, start: `${DAY}T${h}:00`, end: `${DAY}T${h}:30` },
        })).status);
      }
      assert.deepEqual(results, [201, 201, 201, 201, 201, 400]);
    });

    it('параллельные запросы на один слот: успешен ровно один', async () => {
      const users = await Promise.all([1, 2, 3, 4, 5].map((i) => srv.request('POST', '/api/auth/register', {
        body: { email: `race${i}@corp.ru`, name: `Гонщик ${i}`, password: 'Password1' },
      })));
      const results = await Promise.all(users.map((u) => srv.request('POST', '/api/bookings', {
        token: u.body.token, body: { roomId: 4, title: 'Гонка', start: `${DAY}T15:00`, end: `${DAY}T16:00` },
      })));
      const statuses = results.map((r) => r.status).sort();
      assert.deepEqual(statuses, [201, 409, 409, 409, 409]);
    });

    it('триггер БД не даёт вставить пересечение в обход API', () => {
      assert.throws(() => srv.db.prepare(
        'INSERT INTO bookings (room_id, user_id, title, start_at, end_at) VALUES (4, 1, ?, ?, ?)'
      ).run('Обход', `${DAY} 15:30`, `${DAY} 16:30`), /BOOKING_OVERLAP/);
    });
  });

  describe('Администрирование и безопасность', () => {
    it('статистика доступна только администратору', async () => {
      assert.equal((await srv.request('GET', '/api/admin/stats', { token: aliceToken })).status, 403);
      const res = await srv.request('GET', '/api/admin/stats', { token: adminToken });
      assert.equal(res.status, 200);
      assert.ok(res.body.totals.active_bookings >= 1);
      assert.ok(Array.isArray(res.body.rooms));
    });

    it('журнал аудита фиксирует неудачные входы', async () => {
      const res = await srv.request('GET', '/api/admin/audit', { token: adminToken });
      assert.ok(res.body.events.some((e) => e.action === 'login_failed'));
    });

    it('заголовки безопасности присутствуют', async () => {
      const res = await srv.request('GET', '/api/health');
      assert.match(res.headers.get('content-security-policy'), /default-src 'self'/);
      assert.equal(res.headers.get('x-frame-options'), 'DENY');
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(res.headers.get('x-powered-by'), null);
    });

    it('неизвестный маршрут API — 404 в формате JSON', async () => {
      const res = await srv.request('GET', '/api/unknown');
      assert.equal(res.status, 404);
      assert.equal(res.body.error.code, 'NOT_FOUND');
    });
  });
});

describe('Ограничение частоты входа (brute-force)', () => {
  it('после N неудачных попыток — 429', async () => {
    const srv = await startTestServer({ overrides: { loginMaxAttempts: 3 } });
    try {
      const statuses = [];
      for (let i = 0; i < 4; i++) {
        statuses.push((await srv.request('POST', '/api/auth/login', { body: { email: 'a@b.cd', password: 'x' } })).status);
      }
      assert.deepEqual(statuses, [401, 401, 401, 429]);
    } finally {
      await srv.close();
    }
  });
});
