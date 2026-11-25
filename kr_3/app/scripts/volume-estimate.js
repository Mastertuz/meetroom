'use strict';

// Оценка объёмов и скорости запросов на реалистичных данных (ПР9–10): заполняем БД N бронями и меряем.
// Запуск: node scripts/volume-estimate.js [N=100000] [комнат=50] [пользователей=2000]
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase, seed, transaction } = require('../src/db');
const { hashPasswordSync } = require('../src/security/password');

const N = Number(process.argv[2]) || 100_000;
const ROOMS = Number(process.argv[3]) || 50;
const USERS = Number(process.argv[4]) || 2000;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meetroom-vol-'));
const file = path.join(dir, 'vol.db');
const db = openDatabase(file);
seed(db, { adminEmail: 'admin@meetroom.local', adminPassword: 'Admin12345' });

// ---- заполнение ----
const hash = hashPasswordSync('Password1');
const t0 = performance.now();
transaction(db, () => {
  const u = db.prepare('INSERT INTO users (email, name, password_hash) VALUES (?, ?, ?)');
  for (let i = 0; i < USERS; i++) u.run(`user${i}@corp.ru`, `Сотрудник ${i}`, hash);
  const r = db.prepare('INSERT INTO rooms (name, capacity, floor) VALUES (?, ?, ?)');
  for (let i = 0; i < ROOMS; i++) r.run(`Комната ${i}`, 2 + (i % 20), i % 10);
  const link = db.prepare('INSERT OR IGNORE INTO room_equipment (room_id, equipment_id) VALUES (?, ?)');
  for (let room = 1; room <= ROOMS + 4; room++) for (const eq of [1, 2, 3, 4, 5]) if ((room + eq) % 2 === 0) link.run(room, eq);
});
const insB = db.prepare('INSERT INTO bookings (room_id, user_id, title, start_at, end_at, status) VALUES (?, ?, ?, ?, ?, ?)');
const insP = db.prepare('INSERT OR IGNORE INTO booking_participants (booking_id, user_id) VALUES (?, ?)');
let inserted = 0; let seedRng = 42;
const rnd = () => { seedRng = (seedRng * 1664525 + 1013904223) % 4294967296; return seedRng / 4294967296; };
const pad = (n) => String(n).padStart(2, '0');
const day = new Date(2024, 0, 1);
let lastDay = '';
transaction(db, () => {
  while (inserted < N) {
    if (day.getDay() !== 0 && day.getDay() !== 6) {
      const ds = `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
      lastDay = ds;
      for (let room = 1; room <= ROOMS + 4 && inserted < N; room++) {
        for (let h = 8; h < 21 && inserted < N; h++) {
          if (rnd() > 0.35) continue; // загрузка ~35% слотов
          const cancelled = rnd() < 0.12;
          const { lastInsertRowid } = insB.run(room, 1 + Math.floor(rnd() * (USERS + 1)), `Встреча ${inserted}`,
            `${ds} ${pad(h)}:00`, `${ds} ${pad(h)}:45`, cancelled ? 'cancelled' : 'active');
          if (!cancelled && rnd() < 0.5) for (let k = 0; k < 3; k++) insP.run(lastInsertRowid, 1 + Math.floor(rnd() * USERS));
          inserted++;
        }
      }
    }
    day.setDate(day.getDate() + 1);
  }
});
const fillSec = (performance.now() - t0) / 1000;
db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
db.exec('ANALYZE');

// ---- измерения ----
const size = (f) => (fs.existsSync(f) ? fs.statSync(f).size : 0);
const mb = (b) => (b / 1048576).toFixed(1);
const counts = Object.fromEntries(['users', 'rooms', 'bookings', 'booking_participants', 'room_equipment'].map((t) => [t, db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n]));

function bench(name, sql, argsFn, iterations = 300) {
  const stmt = db.prepare(sql);
  for (let i = 0; i < 20; i++) stmt.all(...argsFn(i)); // прогрев
  const times = [];
  for (let i = 0; i < iterations; i++) {
    const a = argsFn(i);
    const s = performance.now();
    stmt.all(...a);
    times.push(performance.now() - s);
  }
  times.sort((x, y) => x - y);
  const plan = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...argsFn(0)).map((r) => r.detail).join(' | ');
  return { name, p50: times[Math.floor(times.length * 0.5)], p95: times[Math.floor(times.length * 0.95)], plan };
}
const midDay = '2025-03-12';
const results = [
  bench('Проверка пересечения при создании брони',
    `SELECT id FROM bookings WHERE room_id = ? AND status = 'active' AND id <> ? AND start_at < ? AND end_at > ? LIMIT 1`,
    (i) => [1 + (i % ROOMS), 0, `${midDay} 10:30`, `${midDay} 10:00`]),
  bench('Мои брони (предстоящие), 1 пользователь',
    `SELECT b.*, r.name FROM bookings b JOIN rooms r ON r.id = b.room_id WHERE b.user_id = ? AND b.status = 'active' AND b.end_at > ? ORDER BY b.start_at LIMIT 50`,
    (i) => [2 + (i % USERS), '2025-01-01 00:00']),
  bench('Расписание комнаты на день',
    `SELECT b.id, b.title, b.start_at, b.end_at, u.name FROM bookings b JOIN users u ON u.id = b.user_id WHERE b.room_id = ? AND b.status = 'active' AND b.start_at >= ? AND b.start_at < ? ORDER BY b.start_at`,
    (i) => [1 + (i % ROOMS), `${midDay} 00:00`, `${midDay} 24:00`]),
  bench('Поиск свободных комнат на интервал (с фильтром по оборудованию)',
    `SELECT r.id FROM rooms r WHERE r.is_active = 1 AND r.capacity >= ? AND (SELECT COUNT(*) FROM room_equipment re JOIN equipment e ON e.id = re.equipment_id WHERE re.room_id = r.id AND e.code IN ('projector','vc')) = 2
       AND NOT EXISTS (SELECT 1 FROM bookings b WHERE b.room_id = r.id AND b.status = 'active' AND b.start_at < ? AND b.end_at > ?) ORDER BY r.capacity LIMIT 20`,
    () => [4, `${midDay} 11:00`, `${midDay} 10:00`]),
  bench('Мои приглашения (участник)',
    `SELECT b.id FROM booking_participants p JOIN bookings b ON b.id = p.booking_id WHERE p.user_id = ? AND b.status = 'active' AND b.end_at > ? ORDER BY b.start_at LIMIT 50`,
    (i) => [1 + (i % USERS), '2025-01-01 00:00']),
  bench('Счётчик непрочитанных уведомлений',
    `SELECT COUNT(*) FROM notifications WHERE user_id = ? AND is_read = 0`, (i) => [1 + (i % USERS)]),
  bench('Статистика загрузки (представление v_room_load, полный проход по броням)',
    `SELECT * FROM v_room_load ORDER BY booked_minutes DESC`, () => [], 10),
];

console.log(`\nОбъём данных: ${JSON.stringify(counts)}`);
console.log(`Заполнение: ${inserted} броней за ${fillSec.toFixed(1)} с (${Math.round(inserted / fillSec)} вставок/с, с триггером проверки пересечений)`);
console.log(`Размер файла БД: ${mb(size(file))} МБ (${(size(file) / inserted).toFixed(0)} байт на бронь с индексами и участниками)`);
console.log(`Период данных: 2024-01-01 … ${lastDay}\n`);
console.log('| Запрос | p50, мс | p95, мс | План выполнения |\n|---|---|---|---|');
for (const r of results) console.log(`| ${r.name} | ${r.p50.toFixed(3)} | ${r.p95.toFixed(3)} | ${r.plan} |`);
db.close();
fs.rmSync(dir, { recursive: true });
