'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { openDatabase, migrate, listMigrations, schemaVersion, seed } = require('../../src/db');

const MIGRATIONS = path.join(__dirname, '..', '..', 'src', 'db', 'migrations');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'meetroom-mig-'));

describe('Миграции БД', () => {
  it('на пустой БД применяются все миграции по порядку', () => {
    const db = openDatabase(':memory:');
    const files = listMigrations();
    assert.equal(schemaVersion(db), files.at(-1).version);
    assert.deepEqual(
      db.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map((r) => r.version),
      files.map((m) => m.version));
    db.close();
  });

  it('повторный запуск ничего не меняет (идемпотентность)', () => {
    const db = openDatabase(':memory:');
    assert.deepEqual(migrate(db), []);
    db.close();
  });

  it('БД версии 1.0 обновляется без потери данных, has_projector переносится в оборудование', () => {
    // имитируем боевую БД v1.0: только baseline-схема и данные
    const db = new DatabaseSync(':memory:');
    db.exec('PRAGMA foreign_keys = ON');
    db.exec(fs.readFileSync(path.join(MIGRATIONS, '001_init.sql'), 'utf8'));
    db.exec(`INSERT INTO users (email, name, password_hash, role) VALUES ('old@corp.ru', 'Старый', 'x:y', 'user')`);
    db.exec(`INSERT INTO rooms (name, capacity, floor, has_projector) VALUES ('С проектором', 8, 1, 1), ('Без', 4, 1, 0)`);
    db.exec(`INSERT INTO bookings (room_id, user_id, title, start_at, end_at) VALUES (1, 1, 'Старая встреча', '2026-09-22 10:00', '2026-09-22 11:00')`);

    const applied = migrate(db);
    assert.ok(applied.includes(1) && applied.length === listMigrations().length, 'baseline 001 тоже зарегистрирован');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM bookings').get().n, 1, 'бронь сохранилась');
    const links = db.prepare(`SELECT r.name, e.code FROM room_equipment re JOIN rooms r ON r.id = re.room_id
                              JOIN equipment e ON e.id = re.equipment_id`).all();
    assert.deepEqual(links.map((l) => `${l.name}:${l.code}`), ['С проектором:projector']);
    assert.equal(db.prepare('SELECT version FROM rooms WHERE id = 1').get().version, 1);
    db.close();
  });

  it('ошибка в миграции откатывает её целиком, предыдущие остаются применёнными', () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, '001_ok.sql'), 'CREATE TABLE a (id INTEGER);');
    fs.writeFileSync(path.join(dir, '002_bad.sql'), 'CREATE TABLE b (id INTEGER); INSERT INTO нет_такой_таблицы VALUES (1);');
    const db = new DatabaseSync(':memory:');
    assert.throws(() => migrate(db, dir), /002_bad не применена/);
    assert.equal(schemaVersion(db), 1);
    const tables = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('a', 'b')`).all();
    assert.deepEqual(tables.map((t) => t.name), ['a'], 'таблица b из неудавшейся миграции не создана');
    db.close();
    fs.rmSync(dir, { recursive: true });
  });

  it('версия комнаты растёт при изменении, но не при чтении', () => {
    const db = openDatabase(':memory:');
    seed(db, { adminEmail: 'a@b.cc', adminPassword: 'Password1' });
    assert.equal(db.prepare('SELECT version FROM rooms WHERE id = 1').get().version, 1);
    db.exec(`UPDATE rooms SET capacity = 5 WHERE id = 1`);
    const r = db.prepare('SELECT version, updated_at FROM rooms WHERE id = 1').get();
    assert.equal(r.version, 2);
    assert.ok(r.updated_at);
    db.close();
  });

  it('ограничения целостности: дубли оборудования, чужие ключи, пустое имя', () => {
    const db = openDatabase(':memory:');
    seed(db, { adminEmail: 'a@b.cc', adminPassword: 'Password1' });
    assert.throws(() => db.exec(`INSERT INTO equipment (code, name) VALUES ('projector', 'Другой')`), /UNIQUE/);
    assert.throws(() => db.exec(`INSERT INTO equipment (code, name) VALUES ('Bad Code', 'Плохой код')`), /CHECK/);
    assert.throws(() => db.exec(`INSERT INTO room_equipment (room_id, equipment_id) VALUES (999, 1)`), /FOREIGN KEY/);
    assert.throws(() => db.exec(`INSERT INTO booking_participants (booking_id, user_id) VALUES (1, 1)`), /FOREIGN KEY/);
    assert.throws(() => db.exec(`DELETE FROM equipment WHERE code = 'projector'`), /FOREIGN KEY/, 'RESTRICT: оборудование используется');
    db.close();
  });

  it('каскады: удаление пользователя убирает его участие и уведомления', () => {
    const db = openDatabase(':memory:');
    seed(db, { adminEmail: 'a@b.cc', adminPassword: 'Password1' });
    db.exec(`INSERT INTO users (email, name, password_hash) VALUES ('u@corp.ru', 'Юзер', 'x:y')`);
    db.exec(`INSERT INTO bookings (room_id, user_id, title, start_at, end_at) VALUES (1, 1, 'T', '2026-09-22 10:00', '2026-09-22 11:00')`);
    db.exec(`INSERT INTO booking_participants VALUES (1, 2)`);
    db.exec(`INSERT INTO notifications (user_id, booking_id, type, message) VALUES (2, 1, 'booking_invited', 'm')`);
    db.exec('DELETE FROM users WHERE id = 2');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM booking_participants').get().n, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM notifications').get().n, 0);
    db.close();
  });

  it('план запроса фильтра по оборудованию использует индекс (без полного сканирования room_equipment)', () => {
    const db = openDatabase(':memory:');
    const plan = db.prepare(`EXPLAIN QUERY PLAN SELECT room_id FROM room_equipment WHERE equipment_id = 1`).all()
      .map((r) => r.detail).join(' | ');
    assert.match(plan, /SEARCH room_equipment USING (COVERING )?(INDEX|PRIMARY KEY)/);
    const plan2 = db.prepare(`EXPLAIN QUERY PLAN SELECT * FROM notifications WHERE user_id = 1 AND is_read = 0 ORDER BY id DESC`).all()
      .map((r) => r.detail).join(' | ');
    assert.match(plan2, /idx_notifications_user/);
    db.close();
  });
});
