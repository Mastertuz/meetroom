'use strict';

// ПР17: схема и CRUD-скрипты проверяются на настоящей СУБД.
const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { openDatabase } = require('../../src/db');

const blocks = Object.fromEntries(fs.readFileSync(path.join(__dirname, '..', '..', 'docs', 'sql', 'crud.sql'), 'utf8')
  .split(/^-- @/m).slice(1).map((b) => [b.slice(0, b.indexOf('\n')), b.slice(b.indexOf('\n'))]));

let db;
beforeEach(() => { db = openDatabase(':memory:'); });
afterEach(() => db.close());
const upTo = (name) => { for (const [k, sql] of Object.entries(blocks)) { if (k === name) return; if (!k.startsWith('read')) db.exec(sql); } };
const rows = (name) => db.prepare(blocks[name]).all();

describe('CRUD-скрипты docs/sql/crud.sql', () => {
  it('создание и чтение', () => {
    upTo('update_booking');
    assert.deepEqual(rows('read_free_rooms').map((r) => r.name), ['Альфа', 'Гамма']);
    assert.deepEqual(rows('read_schedule').map((r) => r.title), ['Планёрка', 'Ретроспектива']);
    assert.equal(rows('read_my_bookings').length, 2);
    assert.deepEqual(rows('read_room_load').map((r) => [r.room_name, r.booked_minutes]), [['Бета', 150], ['Гамма', 60], ['Альфа', 0]]);
  });
  it('изменение и удаление', () => {
    upTo('нет такого');
    assert.equal(db.prepare('SELECT start_at FROM bookings WHERE id = 1').get().start_at, '2026-12-01 14:00');
    assert.deepEqual(rows('read_room_load').map((r) => [r.room_name, r.booked_minutes]), [['Бета', 60], ['Гамма', 60]]);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM bookings').get().n, 3, 'отмена не удаляет строку');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM booking_participants').get().n, 0);
  });
});

describe('Ограничения целостности', () => {
  const bad = (sql, re) => assert.throws(() => db.exec(sql), re, sql);
  beforeEach(() => upTo('update_booking'));

  it('CHECK: значения вне допустимых отклоняет сама СУБД', () => {
    bad(`INSERT INTO rooms (name, capacity, floor) VALUES ('Х', 0, 1)`, /CHECK/);
    bad(`INSERT INTO users (email, name, password_hash, role) VALUES ('x@y.zz', 'Имя', 'h', 'root')`, /CHECK/);
    bad(`INSERT INTO bookings (room_id, user_id, title, start_at, end_at) VALUES (1, 1, 'T', '2026-12-03 10:00', '2026-12-04 09:00')`, /CHECK/);
    bad(`INSERT INTO bookings (room_id, user_id, title, start_at, end_at) VALUES (1, 1, 'T', '01.12.2026', '2026-12-01 11:00')`, /CHECK/);
    bad(`INSERT INTO feedback (rating, category, message) VALUES (6, 'bug', 'сообщение')`, /CHECK/);
    bad(`INSERT INTO sessions (id, user_id, created_at, last_used_at, expires_at) VALUES ('x', 1, 1, 1, 2)`, /CHECK/);
    bad(`INSERT INTO sessions (id, user_id, created_at, last_used_at, expires_at, revoked_at) VALUES ('${'0'.repeat(36)}', 1, 1, 1, 2, 1)`, /CHECK/);
    bad(`INSERT INTO activity_events (visitor, session, event, device, created_at) VALUES ('anna@corp.ru', '${'0'.repeat(16)}', 'view.my', 'desktop', '2026-12-01 10:00:00')`, /CHECK/);
    bad('INSERT INTO booking_series (user_id, weeks) VALUES (1, 9)', /CHECK/);
  });
  it('UNIQUE и FOREIGN KEY', () => {
    bad(`INSERT INTO users (email, name, password_hash) VALUES ('ANNA@corp.ru', 'Другая', 'h')`, /UNIQUE/);
    bad(`INSERT INTO bookings (room_id, user_id, title, start_at, end_at) VALUES (99, 1, 'T', '2026-12-03 10:00', '2026-12-03 11:00')`, /FOREIGN KEY/);
    bad('DELETE FROM rooms WHERE id = 2', /FOREIGN KEY/);
  });
  it('триггер не допускает пересечения, даже если запись идёт мимо приложения; встык — можно', () => {
    bad(`INSERT INTO bookings (room_id, user_id, title, start_at, end_at) VALUES (2, 1, 'T', '2026-12-01 10:30', '2026-12-01 11:30')`, /BOOKING_OVERLAP/);
    bad(`UPDATE bookings SET start_at = '2026-12-01 12:30', end_at = '2026-12-01 13:00' WHERE id = 1`, /BOOKING_OVERLAP/);
    db.exec(`INSERT INTO bookings (room_id, user_id, title, start_at, end_at) VALUES (2, 1, 'T', '2026-12-01 11:00', '2026-12-01 12:00')`);
  });
  it('каскады: удаление пользователя убирает сессии и токены, отзыв остаётся без автора', () => {
    db.exec(`INSERT INTO sessions (id, user_id, created_at, last_used_at, expires_at) VALUES ('${'0'.repeat(36)}', 2, 1, 1, 2);
             INSERT INTO refresh_tokens (token_hash, session_id, created_at) VALUES ('${'a'.repeat(64)}', '${'0'.repeat(36)}', 1);
             INSERT INTO feedback (user_id, rating, category, message) VALUES (2, 5, 'other', 'спасибо');
             DELETE FROM users WHERE id = 2;`);
    const n = (t) => db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n;
    assert.deepEqual([n('sessions'), n('refresh_tokens'), n('feedback')], [0, 0, 1]);
    assert.equal(db.prepare('SELECT user_id FROM feedback').get().user_id, null);
  });
});

describe('Планы запросов: полного просмотра больших таблиц нет', () => {
  const plan = (sql) => db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all().map((r) => r.detail).join(' | ');
  const cases = {
    'пересечение броней': [`SELECT id FROM bookings WHERE room_id = 1 AND status = 'active' AND id <> 0 AND start_at >= '2026-12-01' AND start_at < '2026-12-01 11:00' AND end_at > '2026-12-01 10:00'`, /idx_bookings_room_time \(room_id=\? AND start_at>\? AND start_at<\?\)/],
    'мои брони': [`SELECT * FROM bookings b WHERE b.user_id = 1 AND b.status = 'active' AND b.start_at >= '2026-12-01'`, /idx_bookings_user_start \(user_id=\? AND start_at>\?\)/],
    'действующая сессия': [`SELECT u.id FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = 'x' AND s.user_id = 1`, /sqlite_autoindex_sessions_1 \(id=\?\)/],
    'refresh-токен': [`SELECT * FROM refresh_tokens WHERE token_hash = 'x'`, /PRIMARY KEY \(token_hash=\?\)/],
    'активность за период': [`SELECT event, COUNT(*) FROM activity_events WHERE created_at >= '2026-12-01' AND created_at < '2026-12-08' GROUP BY event`, /idx_activity_time_event \(created_at>\? AND created_at<\?\)/],
    'брони серии': [`SELECT * FROM bookings WHERE series_id = 1 AND start_at > '2026-12-01'`, /idx_bookings_series \(series_id=\? AND start_at>\?\)/],
  };
  for (const [name, [sql, re]] of Object.entries(cases)) {
    it(name, () => { assert.match(plan(sql), re); assert.doesNotMatch(plan(sql), /SCAN (bookings|sessions|activity_events)\b(?! USING)/); });
  }
});

describe('Миграция 009 сохраняет уведомления', () => {
  it('данные и признак прочтения переносятся в новую таблицу', () => {
    const os = require('node:os');
    const { DatabaseSync } = require('node:sqlite');
    const { migrate } = require('../../src/db');
    const dir = path.join(__dirname, '..', '..', 'src', 'db', 'migrations');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mr-mig-'));
    for (const f of fs.readdirSync(dir).filter((x) => x < '009')) fs.copyFileSync(path.join(dir, f), path.join(tmp, f));
    const old = new DatabaseSync(':memory:');
    migrate(old, tmp);
    old.exec(`INSERT INTO users (email, name, password_hash) VALUES ('u@corp.ru', 'User', 'x');
              INSERT INTO notifications (user_id, type, message, is_read) VALUES (1, 'booking_invited', 'а', 1), (1, 'booking_cancelled', 'б', 0);`);
    const snapshot = old.prepare('SELECT * FROM notifications ORDER BY id').all();
    assert.deepEqual(migrate(old), [9]);
    assert.deepEqual(old.prepare('SELECT * FROM notifications ORDER BY id').all(), snapshot);
    old.exec(`INSERT INTO notifications (user_id, type, message) VALUES (1, 'feedback_reply', 'в')`);
    assert.equal(old.prepare('SELECT MAX(id) AS id FROM notifications').get().id, 3);
    old.close();
    fs.rmSync(tmp, { recursive: true });
  });
});
