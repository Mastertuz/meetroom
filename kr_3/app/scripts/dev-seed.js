'use strict';

// Наполняет локальную БД демонстрационными данными (пользователи, брони, уведомления) для скриншотов и ручной проверки.
// Запуск: DB_FILE=./data/demo.db node scripts/dev-seed.js
const { loadConfig } = require('../src/config');
const { openDatabase, seed } = require('../src/db');
const { hashPasswordSync } = require('../src/security/password');

const config = loadConfig();
const db = openDatabase(config.dbFile);
seed(db, config);
const hash = hashPasswordSync('Demo12345');
const names = [['anna@corp.ru', 'Анна Смирнова'], ['boris@corp.ru', 'Борис Кузнецов'], ['vera@corp.ru', 'Вера Попова']];
for (const [email, name] of names) {
  db.prepare('INSERT OR IGNORE INTO users (email, name, password_hash) VALUES (?, ?, ?)').run(email, name, hash);
}
const day = process.argv[2] || (() => {
  const d = new Date(); d.setDate(d.getDate() + 1);
  while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1);
  return d.toISOString().slice(0, 10);
})();
const ins = db.prepare('INSERT INTO bookings (room_id, user_id, title, start_at, end_at) VALUES (?, ?, ?, ?, ?)');
const part = db.prepare('INSERT OR IGNORE INTO booking_participants (booking_id, user_id) VALUES (?, ?)');
const note = db.prepare('INSERT INTO notifications (user_id, booking_id, type, message) VALUES (?, ?, ?, ?)');
if (db.prepare('SELECT COUNT(*) AS n FROM bookings').get().n === 0) {
  const b1 = Number(ins.run(2, 2, 'Спринт-планирование', `${day} 10:00`, `${day} 11:30`).lastInsertRowid);
  const b2 = Number(ins.run(2, 3, 'Ретроспектива', `${day} 14:00`, `${day} 15:00`).lastInsertRowid);
  const b3 = Number(ins.run(3, 4, 'Демо для заказчика', `${day} 09:00`, `${day} 10:00`).lastInsertRowid);
  part.run(b1, 3); part.run(b1, 4);
  note.run(3, b1, 'booking_invited', `Анна Смирнова приглашает на встречу «Спринт-планирование», Бета, ${day.slice(8)}.${day.slice(5, 7)} 10:00–11:30`);
  note.run(4, b1, 'booking_invited', `Анна Смирнова приглашает на встречу «Спринт-планирование», Бета, ${day.slice(8)}.${day.slice(5, 7)} 10:00–11:30`);
  void b2; void b3;
}
console.log('Демо-данные готовы; пароль демо-пользователей: Demo12345, день броней:', day);
db.close();
