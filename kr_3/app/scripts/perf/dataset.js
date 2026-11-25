'use strict';

// Построение тестового набора данных для замеров производительности (ПР17).
// Использование: node scripts/perf/dataset.js <файл.db> [броней=1000000] [комнат=50] [пользователей=2000]
// Код приложения берётся из APP_DIR (по умолчанию — текущий каталог app), чтобы строить набор версией «до».
const fs = require('node:fs');
const path = require('node:path');

const APP_DIR = path.resolve(process.env.APP_DIR || path.join(__dirname, '..', '..'));
const { openDatabase, seed, transaction } = require(path.join(APP_DIR, 'src', 'db'));
const { hashPasswordSync } = require(path.join(APP_DIR, 'src', 'security', 'password'));

function buildDataset(file, { bookings = 1_000_000, rooms = 50, users = 2000, benchUsers = 4000, benchRooms = 60 } = {}) {
  fs.rmSync(file, { force: true });
  const db = openDatabase(file);
  seed(db, { adminEmail: 'admin@meetroom.local', adminPassword: 'Admin12345' });
  const hash = hashPasswordSync('Password1');
  const t0 = performance.now();

  transaction(db, () => {
    const u = db.prepare('INSERT INTO users (email, name, password_hash) VALUES (?, ?, ?)');
    for (let i = 0; i < users; i++) u.run(`user${i}@corp.ru`, `Сотрудник ${i}`, hash);
    // пользователи и комнаты, предназначенные только для замеров записи (без истории броней)
    for (let i = 0; i < benchUsers; i++) u.run(`bench${i}@corp.ru`, `Тест ${i}`, hash);
    const r = db.prepare('INSERT INTO rooms (name, capacity, floor) VALUES (?, ?, ?)');
    for (let i = 0; i < rooms; i++) r.run(`Комната ${i}`, 2 + (i % 20), i % 10);
    for (let i = 0; i < benchRooms; i++) r.run(`Тестовая ${i}`, 30, 5);
    const link = db.prepare('INSERT OR IGNORE INTO room_equipment (room_id, equipment_id) VALUES (?, ?)');
    for (let room = 1; room <= rooms + 4; room++) for (const eq of [1, 2, 3, 4, 5]) if ((room + eq) % 2 === 0) link.run(room, eq);
  });

  const insB = db.prepare('INSERT INTO bookings (room_id, user_id, title, start_at, end_at, status) VALUES (?, ?, ?, ?, ?, ?)');
  const insP = db.prepare('INSERT OR IGNORE INTO booking_participants (booking_id, user_id) VALUES (?, ?)');
  const insN = db.prepare('INSERT INTO notifications (user_id, booking_id, type, message, is_read) VALUES (?, ?, ?, ?, ?)');
  let inserted = 0; let seedRng = 42;
  const rnd = () => { seedRng = (seedRng * 1664525 + 1013904223) % 4294967296; return seedRng / 4294967296; };
  const pad = (n) => String(n).padStart(2, '0');
  // история заканчивается вчера (как в работающей системе); начало подбирается по числу броней
  const perWorkday = (rooms + 4) * 13 * 0.35;
  const yesterday = new Date(); yesterday.setHours(0, 0, 0, 0); yesterday.setDate(yesterday.getDate() - 1);
  const day = new Date(yesterday);
  day.setDate(day.getDate() - Math.ceil((bookings / perWorkday) * 7 / 5 * 1.04));
  let lastDay = '';
  transaction(db, () => {
    while (inserted < bookings && day <= yesterday) {
      if (day.getDay() !== 0 && day.getDay() !== 6) {
        const ds = `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
        lastDay = ds;
        for (let room = 1; room <= rooms + 4 && inserted < bookings; room++) {
          for (let h = 8; h < 21 && inserted < bookings; h++) {
            if (rnd() > 0.35) continue; // загрузка ~35% слотов
            const cancelled = rnd() < 0.12;
            const { lastInsertRowid } = insB.run(room, 1 + Math.floor(rnd() * (users + 1)), `Встреча ${inserted}`,
              `${ds} ${pad(h)}:00`, `${ds} ${pad(h)}:45`, cancelled ? 'cancelled' : 'active');
            if (!cancelled && rnd() < 0.5) {
              for (let k = 0; k < 3; k++) {
                const uid = 1 + Math.floor(rnd() * users);
                insP.run(lastInsertRowid, uid);
                if (rnd() < 0.15) insN.run(uid, lastInsertRowid, 'booking_invited', `Приглашение на встречу ${inserted}`, rnd() < 0.7 ? 1 : 0);
              }
            }
            inserted++;
          }
        }
      }
      day.setDate(day.getDate() + 1);
    }
  });
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  db.exec('ANALYZE');
  const info = { bookings: inserted, lastDay, seconds: (performance.now() - t0) / 1000 };
  db.close();
  return info;
}

module.exports = { buildDataset };

if (require.main === module) {
  const file = path.resolve(process.argv[2] || 'perf-dataset.db');
  const info = buildDataset(file, { bookings: Number(process.argv[3]) || 1_000_000, rooms: Number(process.argv[4]) || 50, users: Number(process.argv[5]) || 2000 });
  console.log(`Набор данных: ${file}; броней ${info.bookings}, период до ${info.lastDay}, ${info.seconds.toFixed(1)} с; размер ${(fs.statSync(file).size / 1048576).toFixed(1)} МБ`);
}
