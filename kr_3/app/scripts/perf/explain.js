'use strict';

// План и время выполнения «горячих» запросов до и после оптимизации ПР17 на одном наборе данных.
// Использование: node scripts/perf/explain.js <набор.db>   (файл копируется во временный каталог, исходный не меняется)
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { migrate } = require('../../src/db');

const src = process.argv[2];
if (!src) { console.error('Использование: explain.js <набор.db>'); process.exit(2); }
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meetroom-explain-'));
const file = path.join(dir, 'x.db');
fs.copyFileSync(src, file);

const db = new DatabaseSync(file);
db.exec('PRAGMA foreign_keys = ON');
const one = (sql, ...p) => db.prepare(sql).get(...p);
const plan = (sql, ...p) => db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...p).map((r) => `    ${r.detail}`).join('\n');
function time(sql, params, reps) {
  const st = db.prepare(sql);
  st.all(...params);
  const t0 = performance.now();
  for (let i = 0; i < reps; i++) st.all(...params);
  return (performance.now() - t0) / reps;
}

const day = '2026-10-05';
const s = `${day} 10:00`, e = `${day} 11:00`;
const nowS = new Date(); const pad = (n) => String(n).padStart(2, '0');
const now = `${nowS.getFullYear()}-${pad(nowS.getMonth() + 1)}-${pad(nowS.getDate())} ${pad(nowS.getHours())}:${pad(nowS.getMinutes())}`;
const today = now.slice(0, 10);
const queries = {
  before: {
    'Проверка пересечения (триггер и приложение)': [`SELECT id FROM bookings WHERE room_id = ? AND status = 'active' AND id <> ? AND start_at < ? AND end_at > ? LIMIT 1`, [7, 0, e, s], 2000],
    'Свободные комнаты на интервал': [`SELECT r.id FROM rooms r WHERE r.is_active = 1 AND NOT EXISTS (SELECT 1 FROM bookings b WHERE b.room_id = r.id AND b.status = 'active' AND b.start_at < ? AND b.end_at > ?)`, [e, s], 20],
    'Статистика загрузки (v_room_load)': [`SELECT room_id, room_name, bookings_count, booked_minutes FROM v_room_load`, [], 3],
    'Мои предстоящие брони': [`SELECT b.id FROM bookings b WHERE b.user_id = ? AND b.status = 'active' AND b.end_at > ? ORDER BY b.start_at LIMIT 50`, [100, now], 500],
    'Приглашения (предстоящие)': [`SELECT b.id FROM booking_participants p JOIN bookings b ON b.id = p.booking_id WHERE p.user_id = ? AND b.status = 'active' AND b.end_at > ? ORDER BY b.start_at LIMIT 50`, [100, now], 100],
  },
  after: {
    'Проверка пересечения (триггер и приложение)': [`SELECT id FROM bookings WHERE room_id = ? AND status = 'active' AND id <> ? AND start_at >= ? AND start_at < ? AND end_at > ? LIMIT 1`, [7, 0, day, e, s], 2000],
    'Свободные комнаты на интервал': [`SELECT r.id FROM rooms r WHERE r.is_active = 1 AND NOT EXISTS (SELECT 1 FROM bookings b WHERE b.room_id = r.id AND b.status = 'active' AND b.start_at >= ? AND b.start_at < ? AND b.end_at > ?)`, [day, e, s], 2000],
    'Статистика загрузки (v_room_load)': [`SELECT room_id, room_name, bookings_count, booked_minutes FROM v_room_load`, [], 2000],
    'Мои предстоящие брони': [`SELECT b.id FROM bookings b WHERE b.user_id = ? AND b.status = 'active' AND b.start_at >= ? AND b.end_at > ? ORDER BY b.start_at LIMIT 50`, [100, today, now], 2000],
    'Приглашения (предстоящие)': [`SELECT b.id FROM bookings b CROSS JOIN booking_participants p ON p.booking_id = b.id WHERE p.user_id = ? AND b.status = 'active' AND b.start_at >= ? AND b.end_at > ? ORDER BY b.start_at LIMIT 50`, [100, today, now], 2000],
  },
};

const rows = one('SELECT COUNT(*) AS n FROM bookings').n;
console.log(`# Набор данных: ${path.basename(src)}, броней: ${rows}\n`);
// 1. старая схема (как есть в наборе данных; версия ${v})
const v = one('SELECT MAX(version) AS v FROM schema_migrations').v;
console.log(`## До (версия схемы ${v})\n`);
const res = { before: {}, after: {} };
for (const [name, [sql, p, reps]] of Object.entries(queries.before)) {
  res.before[name] = time(sql, p, reps);
  console.log(`### ${name}\n  план:\n${plan(sql, ...p)}\n  среднее время: ${res.before[name].toFixed(3)} мс (${reps} повторов)\n`);
}
const t0 = performance.now();
const applied = migrate(db);
console.log(`## Применение миграции ${applied.join(',')}: ${(performance.now() - t0).toFixed(0)} мс\n`);
console.log(`## После (версия схемы ${one('SELECT MAX(version) AS v FROM schema_migrations').v})\n`);
for (const [name, [sql, p, reps]] of Object.entries(queries.after)) {
  res.after[name] = time(sql, p, reps);
  console.log(`### ${name}\n  план:\n${plan(sql, ...p)}\n  среднее время: ${res.after[name].toFixed(3)} мс (${reps} повторов)\n`);
}
console.log('## Итог\n\n| Запрос | до, мс | после, мс | ускорение |\n|---|---|---|---|');
for (const name of Object.keys(queries.before)) {
  console.log(`| ${name} | ${res.before[name].toFixed(3)} | ${res.after[name].toFixed(3)} | ×${(res.before[name] / res.after[name]).toFixed(0)} |`);
}
db.close();
fs.rmSync(dir, { recursive: true, force: true });
