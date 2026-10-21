'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { hashPasswordSync } = require('../security/password');

const SCHEMA_PATH = path.join(__dirname, 'schema.sql');

/**
 * Открывает БД, включает внешние ключи и WAL, применяет схему.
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
  db.exec(fs.readFileSync(SCHEMA_PATH, 'utf8'));
  return db;
}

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

/** Начальные данные: администратор и несколько комнат (только в пустую БД). */
function seed(db, { adminEmail, adminPassword }) {
  const { n } = db.prepare('SELECT COUNT(*) AS n FROM users').get();
  if (n > 0) return false;

  transaction(db, () => {
    db.prepare('INSERT INTO users (email, name, password_hash, role) VALUES (?, ?, ?, ?)')
      .run(adminEmail, 'Администратор', hashPasswordSync(adminPassword), 'admin');

    const insertRoom = db.prepare(
      'INSERT INTO rooms (name, capacity, floor, has_projector, description) VALUES (?, ?, ?, ?, ?)'
    );
    insertRoom.run('Альфа', 4, 2, 0, 'Небольшая комната для созвонов');
    insertRoom.run('Бета', 8, 2, 1, 'Проектор, маркерная доска');
    insertRoom.run('Гамма', 12, 3, 1, 'Большой экран, ВКС-оборудование');
    insertRoom.run('Дельта', 20, 3, 1, 'Конференц-зал');
  });
  return true;
}

module.exports = { openDatabase, transaction, seed };
