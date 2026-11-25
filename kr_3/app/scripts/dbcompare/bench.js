'use strict';

// Сравнение SQLite (в процессе) и PostgreSQL (отдельный сервер) на одинаковой схеме, данных и запросах.
// node bench.js sqlite|postgres — печатает JSON. Запускается в одинаковых контейнерах (run.sh), CPU сервера PostgreSQL добавляет run.sh.
const { randomBytes, scryptSync, createCipheriv } = require('node:crypto');

const ROOMS = 50; const USERS = 1000; const BOOKINGS = 200_000;
const OPS = Number(process.env.OPS) || 20_000;
const pad = (n) => String(n).padStart(2, '0');
const dayOf = (i) => { const d = new Date(Date.UTC(2024, 0, 1)); d.setUTCDate(d.getUTCDate() + i); return d.toISOString().slice(0, 10); };
const ROWS_PER_ROOM_DAY = 8;
const DAYS = Math.ceil(BOOKINGS / ROOMS / ROWS_PER_ROOM_DAY);
const TODAY = dayOf(DAYS - 10);

function* bookings() {
  let n = 0;
  for (let d = 0; d < DAYS; d++) {
    for (let room = 1; room <= ROOMS; room++) {
      for (let k = 0; k < ROWS_PER_ROOM_DAY && n < BOOKINGS; k++, n++) {
        const h = 8 + k;
        yield [room, 1 + ((n * 7919) % USERS), `Встреча ${n}`, `${dayOf(d)} ${pad(h)}:00`, `${dayOf(d)} ${pad(h)}:45`];
      }
    }
  }
}

const SQL = {
  overlap: `SELECT id FROM bookings WHERE room_id = $1 AND status = 'active' AND start_at >= $2 AND start_at < $3 AND end_at > $4 LIMIT 1`,
  my: `SELECT b.*, r.name AS room_name FROM bookings b JOIN rooms r ON r.id = b.room_id WHERE b.user_id = $1 AND b.status = 'active' AND b.start_at >= $2 AND b.end_at > $3 ORDER BY b.start_at LIMIT 20`,
  free: `SELECT r.* FROM rooms r WHERE r.capacity >= $1 AND NOT EXISTS (SELECT 1 FROM bookings b WHERE b.room_id = r.id AND b.status = 'active' AND b.start_at >= $2 AND b.start_at < $3 AND b.end_at > $4) ORDER BY r.capacity LIMIT 12`,
  insert: `INSERT INTO bookings (room_id, user_id, title, start_at, end_at) VALUES ($1, $2, $3, $4, $5)`,
};
const SCHEMA = (pk) => `
  CREATE TABLE rooms (id ${pk}, name TEXT NOT NULL, capacity INTEGER NOT NULL);
  CREATE TABLE bookings (id ${pk}, room_id INTEGER NOT NULL REFERENCES rooms (id), user_id INTEGER NOT NULL, title TEXT NOT NULL,
    start_at TEXT NOT NULL, end_at TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active', CHECK (end_at > start_at));
  CREATE INDEX i1 ON bookings (room_id, start_at, end_at) WHERE status = 'active';
  CREATE INDEX i2 ON bookings (user_id, start_at);`;

async function sqlite() {
  const { DatabaseSync } = require('node:sqlite');
  const file = '/tmp/bench.db';
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA('INTEGER PRIMARY KEY'));
  const st = Object.fromEntries(Object.entries(SQL).map(([k, q]) => [k, db.prepare(q.replace(/\$\d/g, '?'))]));
  const rooms = db.prepare('INSERT INTO rooms (name, capacity) VALUES (?, ?)');
  db.exec('BEGIN');
  for (let i = 1; i <= ROOMS; i++) rooms.run(`Комната ${i}`, 2 + (i % 20));
  for (const b of bookings()) st.insert.run(...b);
  db.exec('COMMIT; ANALYZE; PRAGMA wal_checkpoint(TRUNCATE);');
  return {
    concurrency: 1,
    read: async (k, p) => st[k].all(...p),
    create: async (p, slot) => {
      db.exec('BEGIN IMMEDIATE');
      if (!st.overlap.get(p[0], slot, p[4], p[3])) st.insert.run(...p);
      db.exec('COMMIT');
    },
    size: () => db.prepare('SELECT page_count * page_size AS n FROM pragma_page_count(), pragma_page_size()').get().n,
    close: () => db.close(),
  };
}

async function postgres() {
  const { Pool } = require('pg');
  const pool = new Pool({ host: process.env.PGHOST, user: 'postgres', password: 'bench', database: 'postgres', max: 20 });
  await pool.query(SCHEMA('INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY'));
  for (let i = 1; i <= ROOMS; i++) await pool.query('INSERT INTO rooms (name, capacity) VALUES ($1, $2)', [`Комната ${i}`, 2 + (i % 20)]);
  let batch = [];
  const flush = async () => {
    const cols = [0, 1, 2, 3, 4].map((c) => batch.map((b) => b[c]));
    await pool.query('INSERT INTO bookings (room_id, user_id, title, start_at, end_at) SELECT * FROM unnest($1::int[], $2::int[], $3::text[], $4::text[], $5::text[])', cols);
    batch = [];
  };
  for (const b of bookings()) { batch.push(b); if (batch.length === 5000) await flush(); }
  if (batch.length) await flush();
  await pool.query('VACUUM ANALYZE');
  const named = (k, values) => ({ name: k, text: SQL[k], values }); // подготовленные запросы, как и в SQLite
  return {
    concurrency: 20,
    read: async (k, p) => (await pool.query(named(k, p))).rows,
    create: async (p, slot) => {
      const c = await pool.connect();
      try {
        await c.query('BEGIN');
        await c.query({ name: 'lock', text: 'SELECT 1 FROM rooms WHERE id = $1 FOR UPDATE', values: [p[0]] });
        const { rows } = await c.query(named('overlap', [p[0], slot, p[4], p[3]]));
        if (!rows.length) await c.query(named('insert', p));
        await c.query('COMMIT');
      } finally { c.release(); }
    },
    size: async () => Number((await pool.query(`SELECT pg_total_relation_size('bookings') + pg_total_relation_size('rooms') AS n`)).rows[0].n),
    close: () => pool.end(),
  };
}

async function measure(concurrency, total, fn) {
  const lat = []; let i = 0;
  const cpu0 = process.cpuUsage(); const t0 = performance.now();
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (i < total) { const n = i++; const s = performance.now(); await fn(n); lat.push(performance.now() - s); }
  }));
  const sec = (performance.now() - t0) / 1000; const c = process.cpuUsage(cpu0);
  lat.sort((a, b) => a - b);
  const p = (q) => Number(lat[Math.floor(lat.length * q)].toFixed(3));
  return { ops: total, rps: Math.round(total / sec), p50: p(0.5), p95: p(0.95), nodeCpuMsPer1000: Number(((c.user + c.system) / total).toFixed(1)) };
}

(async () => {
  const engine = process.argv[2];
  const d = await (engine === 'sqlite' ? sqlite() : postgres());
  const ops = {
    free: (n) => d.read('free', [4, TODAY, `${TODAY} ${pad(9 + (n % 8))}:00`, `${TODAY} ${pad(8 + (n % 8))}:30`]),
    my: (n) => d.read('my', [1 + (n % USERS), TODAY, `${TODAY} 10:00`]),
    create: (n) => { const day = dayOf(DAYS + 1 + Math.floor(n / (ROOMS * 10))); const h = 8 + (Math.floor(n / ROOMS) % 10); return d.create([1 + (n % ROOMS), 1 + (n % USERS), 'Новая', `${day} ${pad(h)}:00`, `${day} ${pad(h)}:30`], day); },
  };
  if (process.env.WAIT_FILE) { // данные загружены: run.sh снимает показания CPU сервера и даёт команду продолжать
    require('node:fs').writeFileSync(process.env.WAIT_FILE, 'ready');
    while (require('node:fs').existsSync(process.env.WAIT_FILE)) await new Promise((r) => { setTimeout(r, 50); });
  }
  const out = { engine, rows: BOOKINGS, sizeMb: Number((await d.size() / 2 ** 20).toFixed(1)) };
  await measure(d.concurrency, 2000, ops.free); // прогрев
  for (const [name, fn] of Object.entries(ops)) {
    out[`${name}_1`] = await measure(1, Math.min(OPS, 5000), fn);
    if (d.concurrency > 1 && name !== 'create') out[`${name}_20`] = await measure(20, OPS, fn);
    if (d.concurrency > 1 && name === 'create') out.create_20 = await measure(20, 5000, (n) => fn(n + 50_000));
  }
  out.rssMb = Number((process.memoryUsage().rss / 2 ** 20).toFixed(1));
  if (engine === 'sqlite') { // цена шифрования на том же процессоре
    const key = randomBytes(32); const row = randomBytes(200); const page = randomBytes(4096);
    const per = (n, fn) => { const t = process.cpuUsage(); for (let i = 0; i < n; i++) fn(); const c = process.cpuUsage(t); return Number(((c.user + c.system) / n).toFixed(2)); };
    const enc = (buf) => () => { const iv = randomBytes(12); const c = createCipheriv('aes-256-gcm', key, iv); c.update(buf); c.final(); c.getAuthTag(); };
    out.crypto = { scryptLoginUs: per(30, () => scryptSync('Password1', 'salt-salt-salt-1', 64, { N: 16384, r: 8, p: 1 })), aesRow200bUs: per(50_000, enc(row)), aesPage4kUs: per(50_000, enc(page)) };
  }
  console.log(JSON.stringify(out));
  await d.close();
})();
