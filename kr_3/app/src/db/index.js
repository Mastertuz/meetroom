'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { hashPasswordSync } = require('../security/password');

const MIGRATIONS_DIR = path.join(__dirname, 'migrations');

/**
 * Открывает БД, включает внешние ключи и WAL, применяет непримёненные миграции.
 * @param {string} filename путь к файлу БД или ':memory:'
 */
function openDatabase(filename) {
  if (filename !== ':memory:') {
    fs.mkdirSync(path.dirname(filename), { recursive: true });
  }
  const db = new DatabaseSync(filename);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  if (filename !== ':memory:') {
    // WAL: читатели не блокируют писателя — важно для веб-нагрузки
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA synchronous = NORMAL;');
  }
  // LIKE в SQLite нечувствителен к регистру только для ASCII, поэтому кириллический поиск
  // идёт через ulower(): lower-case по правилам Unicode, как в JavaScript.
  db.function('ulower', { deterministic: true }, (s) => (s == null ? null : String(s).toLowerCase()));
  migrate(db);
  return db;
}

/** Список миграций из каталога: файлы вида 001_name.sql, в порядке номеров. */
function listMigrations(dir = MIGRATIONS_DIR) {
  return fs.readdirSync(dir)
    .map((file) => /^(\d{3})_(.+)\.sql$/.exec(file))
    .filter(Boolean)
    .map((m) => ({ version: Number(m[1]), name: m[2], file: path.join(dir, m[0]) }))
    .sort((a, b) => a.version - b.version);
}

/**
 * Применяет миграции по порядку. Каждая выполняется в своей транзакции вместе с записью
 * в schema_migrations, поэтому при ошибке БД остаётся на предыдущей версии.
 * БД версии 1.0 (без таблицы schema_migrations) получает baseline 001: он написан на IF NOT EXISTS.
 */
function migrate(db, dir = MIGRATIONS_DIR) {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version    INTEGER PRIMARY KEY,
    name       TEXT NOT NULL,
    applied_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
  )`);
  const applied = new Set(db.prepare('SELECT version FROM schema_migrations').all().map((r) => r.version));
  const done = [];
  for (const m of listMigrations(dir)) {
    if (applied.has(m.version)) continue;
    const sql = fs.readFileSync(m.file, 'utf8');
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(sql);
      db.prepare('INSERT INTO schema_migrations (version, name) VALUES (?, ?)').run(m.version, m.name);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw new Error(`Миграция ${String(m.version).padStart(3, '0')}_${m.name} не применена: ${err.message}`);
    }
    done.push(m.version);
  }
  return done;
}

const schemaVersion = (db) => db.prepare('SELECT COALESCE(MAX(version), 0) AS v FROM schema_migrations').get().v;

/** Выполняет fn внутри транзакции (BEGIN IMMEDIATE исключает гонки записи). */
function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

/** Начальные данные: администратор, комнаты и их оборудование (только в пустую БД). */
function seed(db, { adminEmail, adminPassword }) {
  const { n } = db.prepare('SELECT COUNT(*) AS n FROM users').get();
  if (n > 0) return false;

  transaction(db, () => {
    db.prepare('INSERT INTO users (email, name, password_hash, role) VALUES (?, ?, ?, ?)')
      .run(adminEmail, 'Администратор', hashPasswordSync(adminPassword), 'admin');

    const eq = Object.fromEntries(db.prepare('SELECT code, id FROM equipment').all().map((e) => [e.code, e.id]));
    const insertRoom = db.prepare(
      'INSERT INTO rooms (name, capacity, floor, has_projector, description) VALUES (?, ?, ?, ?, ?)'
    );
    const link = db.prepare('INSERT INTO room_equipment (room_id, equipment_id, quantity) VALUES (?, ?, 1)');
    const rooms = [
      ['Альфа', 4, 2, 'Небольшая комната для созвонов', ['phone']],
      ['Бета', 8, 2, 'Проектор, маркерная доска', ['projector', 'whiteboard']],
      ['Гамма', 12, 3, 'Большой экран, ВКС-оборудование', ['projector', 'screen', 'vc']],
      ['Дельта', 20, 3, 'Конференц-зал', ['projector', 'screen', 'vc', 'whiteboard']],
    ];
    for (const [name, cap, floor, desc, items] of rooms) {
      const { lastInsertRowid } = insertRoom.run(name, cap, floor, items.includes('projector') ? 1 : 0, desc);
      for (const code of items) link.run(lastInsertRowid, eq[code]);
    }
  });
  return true;
}

module.exports = { openDatabase, migrate, listMigrations, schemaVersion, transaction, seed };
