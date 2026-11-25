'use strict';

// Проверки оптимизаций ПР17: предагрегат room_load, ограниченный диапазон проверки пересечений, кэш запросов.
// Оптимизация не должна менять поведение, поэтому здесь в основном проверяется эквивалентность результатов.

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { openDatabase, migrate } = require('../../src/db');
const { createStatementCache } = require('../../src/db/statements');

const MIGRATIONS = path.join(__dirname, '..', '..', 'src', 'db', 'migrations');

/** Эталон: пересчёт загрузки «в лоб» по таблице броней (то, что раньше делало представление). */
const recompute = (db) => db.prepare(`
  SELECT r.id AS room_id,
         COALESCE(SUM(b.status = 'active'), 0) AS bookings_count,
         COALESCE(SUM(CASE WHEN b.status = 'active' THEN
           (CAST(substr(b.end_at, 12, 2) AS INTEGER) * 60 + CAST(substr(b.end_at, 15, 2) AS INTEGER))
         - (CAST(substr(b.start_at, 12, 2) AS INTEGER) * 60 + CAST(substr(b.start_at, 15, 2) AS INTEGER)) END), 0) AS booked_minutes,
         COALESCE(SUM(b.status = 'cancelled'), 0) AS cancelled_count
  FROM rooms r LEFT JOIN bookings b ON b.room_id = r.id GROUP BY r.id ORDER BY r.id`).all();

const stored = (db) => db.prepare(`
  SELECT r.id AS room_id, COALESCE(l.bookings_count, 0) AS bookings_count, COALESCE(l.booked_minutes, 0) AS booked_minutes,
         COALESCE(l.cancelled_count, 0) AS cancelled_count
  FROM rooms r LEFT JOIN room_load l ON l.room_id = r.id ORDER BY r.id`).all();

function dbWithRooms() {
  const db = openDatabase(':memory:');
  db.exec(`INSERT INTO users (email, name, password_hash) VALUES ('u@corp.ru', 'User One', 'x:y')`);
  db.exec(`INSERT INTO rooms (name, capacity, floor) VALUES ('Room 1', 4, 1), ('Room 2', 4, 1), ('Room 3', 4, 1)`);
  return db;
}
const add = (db, room, start, end, status = 'active') =>
  db.prepare('INSERT INTO bookings (room_id, user_id, title, start_at, end_at, status) VALUES (?, 1, ?, ?, ?, ?)')
    .run(room, 'T', start, end, status).lastInsertRowid;

describe('Предагрегат room_load (миграция 007)', () => {
  it('счётчики совпадают с пересчётом после вставок, переноса, отмены и удаления', () => {
    const db = dbWithRooms();
    const a = add(db, 1, '2026-10-30 10:00', '2026-10-30 11:00');
    add(db, 1, '2026-10-30 12:00', '2026-10-30 12:45');
    const c = add(db, 2, '2026-10-30 09:00', '2026-10-30 10:30', 'cancelled');
    const d = add(db, 2, '2026-10-31 09:00', '2026-10-31 10:00');
    assert.deepEqual(stored(db), recompute(db));

    db.prepare(`UPDATE bookings SET start_at = '2026-11-02 14:00', end_at = '2026-11-02 16:00' WHERE id = ?`).run(a); // перенос по времени
    assert.deepEqual(stored(db), recompute(db));
    db.prepare('UPDATE bookings SET room_id = 3 WHERE id = ?').run(d); // перенос в другую комнату
    assert.deepEqual(stored(db), recompute(db));
    db.prepare(`UPDATE bookings SET status = 'cancelled' WHERE id = ?`).run(a); // отмена
    assert.deepEqual(stored(db), recompute(db));
    db.prepare('DELETE FROM bookings WHERE id = ?').run(c); // удаление отменённой
    db.prepare('DELETE FROM bookings WHERE id = ?').run(d); // удаление активной
    assert.deepEqual(stored(db), recompute(db));
    db.close();
  });

  it('каскадное удаление пользователя тоже учитывается', () => {
    const db = dbWithRooms();
    db.exec(`INSERT INTO users (email, name, password_hash) VALUES ('v@corp.ru', 'User Two', 'x:y')`);
    db.prepare(`INSERT INTO bookings (room_id, user_id, title, start_at, end_at) VALUES (1, 2, 'X', '2026-10-30 10:00', '2026-10-30 11:00')`).run();
    add(db, 1, '2026-10-30 12:00', '2026-10-30 13:00');
    db.prepare('DELETE FROM users WHERE id = 2').run();
    assert.deepEqual(stored(db), recompute(db));
    assert.equal(stored(db)[0].bookings_count, 1);
    db.close();
  });

  it('на БД версии 6 с данными миграция заполняет агрегат и результат совпадает с прежним расчётом через julianday', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'meetroom-perf-mig-'));
    for (const f of fs.readdirSync(MIGRATIONS).filter((x) => /^00[1-6]_/.test(x))) fs.copyFileSync(path.join(MIGRATIONS, f), path.join(tmp, f));
    const db = new DatabaseSync(':memory:');
    db.exec('PRAGMA foreign_keys = ON');
    migrate(db, tmp); // состояние «до оптимизации»
    db.exec(`INSERT INTO users (email, name, password_hash) VALUES ('u@corp.ru', 'User One', 'x:y')`);
    db.exec(`INSERT INTO rooms (name, capacity, floor) VALUES ('Room A', 4, 1), ('Room B', 8, 1)`);
    add(db, 1, '2026-10-30 10:00', '2026-10-30 11:15');
    add(db, 1, '2026-10-30 12:00', '2026-10-30 12:45');
    add(db, 2, '2026-10-30 08:00', '2026-10-30 08:15', 'cancelled');
    const old = db.prepare('SELECT * FROM v_room_load ORDER BY room_id').all(); // прежнее представление (julianday)

    assert.deepEqual(migrate(db), [7, 8, 9]);
    const now = db.prepare('SELECT * FROM v_room_load ORDER BY room_id').all();
    assert.deepEqual(now.map((r) => [r.room_id, r.bookings_count, r.booked_minutes]), old.map((r) => [r.room_id, r.bookings_count, r.booked_minutes]));
    assert.deepEqual(stored(db), recompute(db));
    db.close();
    fs.rmSync(tmp, { recursive: true });
  });
});

describe('Проверка пересечений после оптимизации (поведение не изменилось)', () => {
  const overlapSql = `SELECT id FROM bookings WHERE room_id = ? AND status = 'active' AND id <> ? AND start_at >= ? AND start_at < ? AND end_at > ? LIMIT 1`;

  it('триггер по-прежнему отклоняет пересечения и пропускает смежные брони и другие дни', () => {
    const db = dbWithRooms();
    add(db, 1, '2026-10-30 10:00', '2026-10-30 11:00');
    assert.throws(() => add(db, 1, '2026-10-30 10:30', '2026-10-30 11:30'), /BOOKING_OVERLAP/);
    assert.throws(() => add(db, 1, '2026-10-30 09:00', '2026-10-30 10:15'), /BOOKING_OVERLAP/);
    assert.throws(() => add(db, 1, '2026-10-30 10:15', '2026-10-30 10:45'), /BOOKING_OVERLAP/, 'вложенная');
    assert.throws(() => add(db, 1, '2026-10-30 09:00', '2026-10-30 12:00'), /BOOKING_OVERLAP/, 'охватывающая');
    add(db, 1, '2026-10-30 11:00', '2026-10-30 12:00'); // смежная — можно
    add(db, 1, '2026-10-30 09:00', '2026-10-30 10:00'); // смежная с другой стороны
    add(db, 1, '2026-10-31 10:00', '2026-10-31 11:00'); // другой день
    add(db, 2, '2026-10-30 10:00', '2026-10-30 11:00'); // другая комната
    db.close();
  });

  it('при переносе брони пересечение тоже отклоняется, а свою же бронь конфликтом не считаем', () => {
    const db = dbWithRooms();
    const a = add(db, 1, '2026-10-30 10:00', '2026-10-30 11:00');
    const b = add(db, 1, '2026-10-30 13:00', '2026-10-30 14:00');
    assert.throws(() => db.prepare(`UPDATE bookings SET start_at = '2026-10-30 10:30', end_at = '2026-10-30 13:30' WHERE id = ?`).run(b), /BOOKING_OVERLAP/);
    db.prepare(`UPDATE bookings SET end_at = '2026-10-30 11:30' WHERE id = ?`).run(a); // продление в свободное время
    db.close();
  });

  it('отменённые брони пересечения не создают', () => {
    const db = dbWithRooms();
    add(db, 1, '2026-10-30 10:00', '2026-10-30 11:00', 'cancelled');
    add(db, 1, '2026-10-30 10:00', '2026-10-30 11:00');
    db.close();
  });

  it('запрос приложения даёт тот же результат, что и прежний (без нижней границы), на случайных данных', () => {
    const db = dbWithRooms();
    let seed = 11;
    const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
    for (let i = 0; i < 400; i++) {
      const day = `2026-10-${String(1 + Math.floor(rnd() * 28)).padStart(2, '0')}`;
      const h = 8 + Math.floor(rnd() * 12);
      try { add(db, 1 + Math.floor(rnd() * 3), `${day} ${String(h).padStart(2, '0')}:00`, `${day} ${String(h).padStart(2, '0')}:${rnd() < 0.5 ? '30' : '45'}`); } catch { /* пересечение — ожидаемо */ }
    }
    const oldSql = `SELECT id FROM bookings WHERE room_id = ? AND status = 'active' AND id <> ? AND start_at < ? AND end_at > ? LIMIT 1`;
    const oldQ = db.prepare(oldSql); const newQ = db.prepare(overlapSql);
    for (let i = 0; i < 600; i++) {
      const day = `2026-10-${String(1 + Math.floor(rnd() * 28)).padStart(2, '0')}`;
      const h = 8 + Math.floor(rnd() * 12);
      const start = `${day} ${String(h).padStart(2, '0')}:${rnd() < 0.5 ? '00' : '15'}`;
      const end = `${day} ${String(h + 1).padStart(2, '0')}:${rnd() < 0.5 ? '00' : '45'}`;
      const room = 1 + Math.floor(rnd() * 3);
      assert.equal(Boolean(oldQ.get(room, 0, end, start)), Boolean(newQ.get(room, 0, day, end, start)), `${room} ${start}-${end}`);
    }
    db.close();
  });

  it('план запроса: индекс просматривается в ограниченном диапазоне start_at, а не от начала истории', () => {
    const db = dbWithRooms();
    const plan = db.prepare(`EXPLAIN QUERY PLAN ${overlapSql}`).all(1, 0, '2026-10-30', '2026-10-30 11:00', '2026-10-30 10:00').map((r) => r.detail).join(' | ');
    assert.match(plan, /idx_bookings_room_time \(room_id=\? AND start_at>\? AND start_at<\?\)/);
    db.close();
  });
});

describe('«Мои брони» и «приглашения» после оптимизации (поведение не изменилось)', () => {
  const NOW = '2026-10-15 12:00';
  const day = NOW.slice(0, 10);
  const myOld = `SELECT b.id FROM bookings b WHERE b.user_id = ? AND b.status = 'active' AND b.end_at > ? ORDER BY b.start_at, b.id`;
  const myNew = `SELECT b.id FROM bookings b WHERE b.user_id = ? AND b.status = 'active' AND b.start_at >= ? AND b.end_at > ? ORDER BY b.start_at, b.id`;
  const invOld = `SELECT b.id FROM booking_participants p JOIN bookings b ON b.id = p.booking_id WHERE p.user_id = ? AND b.status = 'active' AND b.end_at > ? ORDER BY b.start_at, b.id`;
  const invNew = `SELECT b.id FROM bookings b CROSS JOIN booking_participants p ON p.booking_id = b.id WHERE p.user_id = ? AND b.status = 'active' AND b.start_at >= ? AND b.end_at > ? ORDER BY b.start_at, b.id`;

  function filled() {
    const db = dbWithRooms();
    for (let u = 2; u <= 4; u++) db.exec(`INSERT INTO users (email, name, password_hash) VALUES ('u${u}@corp.ru', 'User ${u}', 'x:y')`);
    let seed = 5;
    const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
    for (let i = 0; i < 500; i++) {
      const d = `2026-10-${String(1 + Math.floor(rnd() * 28)).padStart(2, '0')}`;
      const h = 8 + Math.floor(rnd() * 12);
      const st = `${d} ${String(h).padStart(2, '0')}:${rnd() < 0.5 ? '00' : '30'}`;
      const en = `${d} ${String(h + 1).padStart(2, '0')}:${rnd() < 0.5 ? '15' : '45'}`;
      try {
        const id = db.prepare('INSERT INTO bookings (room_id, user_id, title, start_at, end_at, status) VALUES (?, ?, ?, ?, ?, ?)')
          .run(1 + Math.floor(rnd() * 3), 1 + Math.floor(rnd() * 4), 'T', st, en, rnd() < 0.2 ? 'cancelled' : 'active').lastInsertRowid;
        for (let u = 1; u <= 4; u++) if (rnd() < 0.4) db.prepare('INSERT OR IGNORE INTO booking_participants (booking_id, user_id) VALUES (?, ?)').run(id, u);
      } catch { /* пересечение — ожидаемо */ }
    }
    return db;
  }

  it('списки «мои брони» и «приглашения» совпадают со старыми запросами, в том числе для броней сегодняшнего дня', () => {
    const db = filled();
    for (const now of [NOW, '2026-10-01 08:00', '2026-10-28 23:59', '2026-10-15 00:00', '2026-11-30 10:00']) {
      for (let u = 1; u <= 4; u++) {
        const d = now.slice(0, 10);
        assert.deepEqual(db.prepare(myNew).all(u, d, now), db.prepare(myOld).all(u, now), `my ${u} ${now}`);
        assert.deepEqual(db.prepare(invNew).all(u, d, now), db.prepare(invOld).all(u, now), `inv ${u} ${now}`);
      }
    }
    assert.ok(db.prepare(invNew).all(1, day, '2026-10-01 08:00').length > 0, 'данные должны давать непустой результат');
    db.close();
  });

  it('план приглашений: сначала частичный индекс предстоящих броней, потом проверка участия по индексу', () => {
    const db = dbWithRooms();
    const plan = db.prepare(`EXPLAIN QUERY PLAN ${invNew}`).all(1, day, NOW).map((r) => r.detail).join(' | ');
    assert.match(plan, /idx_bookings_start_active \(start_at>\?\)/);
    assert.match(plan, /SEARCH p USING PRIMARY KEY \(booking_id=\? AND user_id=\?\)/);
    const planMy = db.prepare(`EXPLAIN QUERY PLAN ${myNew}`).all(1, day, NOW).map((r) => r.detail).join(' | ');
    assert.match(planMy, /idx_bookings_user_start \(user_id=\? AND start_at>\?\)/);
    db.close();
  });
});

describe('Кэш подготовленных запросов', () => {
  it('один и тот же SQL возвращает один и тот же объект, результат корректен', () => {
    const db = new DatabaseSync(':memory:');
    const prep = createStatementCache(db);
    const a = prep('SELECT ? + 1 AS n');
    assert.equal(prep('SELECT ? + 1 AS n'), a);
    assert.equal(a.get(41).n, 42);
    db.close();
  });

  it('размер ограничен: самый давний запрос вытесняется, недавно использованный остаётся', () => {
    const db = new DatabaseSync(':memory:');
    const prep = createStatementCache(db, 2);
    const first = prep('SELECT 1 AS n');
    prep('SELECT 2 AS n');
    prep('SELECT 1 AS n'); // обновили давность первого
    prep('SELECT 3 AS n'); // вытесняется второй
    assert.equal(prep('SELECT 1 AS n'), first);
    db.close();
  });
});
