'use strict';

// Сравнительный замер производительности (ПР17): время отклика, пропускная способность, затраты CPU и памяти.
// Запуск:
//   APP_DIR=<каталог app> DATASET=<файл набора данных> PERF_LABEL=before PERF_OUT=<файл.json> node scripts/perf/bench.js
// Переменные: PERF_SECONDS (по умолчанию 6), PERF_CONC (20). Набор данных строится командой scripts/perf/dataset.js.
// Каждый запуск работает с КОПИЕЙ набора данных, поэтому замеры записи не искажают следующий запуск.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { fork } = require('node:child_process');

const APP_DIR = path.resolve(process.env.APP_DIR || path.join(__dirname, '..', '..'));
const DATASET = path.resolve(process.env.DATASET || 'perf-dataset.db');
const SECONDS = Number(process.env.PERF_SECONDS) || 6;
const CONC = Number(process.env.PERF_CONC) || 20;
const LABEL = process.env.PERF_LABEL || 'run';
const ONLY = process.env.PERF_ONLY ? process.env.PERF_ONLY.split(',') : null;
const SECRET = 'perf-secret-perf-secret-perf-secret-0123456789';
const jwt = require(path.join(APP_DIR, 'src', 'security', 'jwt'));

let seedRng = 7;
const rnd = () => { seedRng = (seedRng * 1664525 + 1013904223) % 4294967296; return seedRng / 4294967296; };
const rint = (a, b) => a + Math.floor(rnd() * (b - a + 1));
const pad = (n) => String(n).padStart(2, '0');
const pct = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];

const USERS = 2000; // пользователи с историей броней: id 2..2001
const BENCH_USER0 = 2002; // пользователи без броней для замеров записи
const ROOMS = 54;
const BENCH_ROOM0 = 1; const BENCH_ROOMS = 54; // запись идёт в комнаты С историей броней: проверка пересечений просматривает индекс
// с версии 3.0 токен привязан к сессии; сами строки сессий создаёт perf/server.js (для 2.0 поле sid просто не читается)
const tokenOf = (sub) => jwt.sign({ sub, sid: `00000000-0000-4000-8000-${String(sub).padStart(12, '0')}` }, SECRET, 3600);
const adminToken = tokenOf(1);
const tokens = new Map();
const userToken = (id) => { if (!tokens.has(id)) tokens.set(id, tokenOf(id)); return tokens.get(id); };

function randomWorkday() {
  for (;;) {
    const d = new Date(2025, 0, 1 + rint(0, 3 * 365));
    if (d.getDay() !== 0 && d.getDay() !== 6) return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }
}

// слоты для создания броней: (комната, день, 15 минут) — все различны
const futureDays = [];
for (let i = 1; futureDays.length < 20; i++) {
  const d = new Date(); d.setDate(d.getDate() + i);
  if (d.getDay() !== 0 && d.getDay() !== 6) futureDays.push(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`);
}
let slotCounter = 0;
function nextBooking() {
  const n = slotCounter++;
  const room = BENCH_ROOM0 + (n % BENCH_ROOMS);
  const rest = Math.floor(n / BENCH_ROOMS);
  const day = futureDays[rest % futureDays.length];
  const slot = Math.floor(rest / futureDays.length); // 0..51 → 08:00..20:45
  if (slot >= 52) throw new Error('Слоты для замеров записи закончились');
  const min = 8 * 60 + slot * 15;
  const fmt = (m) => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
  return {
    token: userToken(BENCH_USER0 + Math.floor(n / 5)), // не более 5 предстоящих броней на пользователя
    body: { roomId: room, title: `Замер ${n}`, start: `${day} ${fmt(min)}`, end: `${day} ${fmt(min + 15)}`, participantIds: n % 3 === 0 ? [2 + (n % USERS), 3 + (n % USERS)] : [] },
  };
}

const SCENARIOS = [
  { id: 'rooms_cached', name: 'GET /rooms (один и тот же запрос)', gen: () => ({ method: 'GET', url: '/api/v1/rooms?minCapacity=4', token: userToken(2) }) },
  { id: 'rooms_varied', name: 'GET /rooms (разные фильтры)', gen: () => {
    const eq = ['', 'projector', 'vc', 'projector,vc', 'whiteboard', 'screen'][rint(0, 5)];
    return { method: 'GET', url: `/api/v1/rooms?minCapacity=${rint(1, 20)}&floor=${rint(0, 9)}${eq ? `&equipment=${eq}` : ''}&limit=${[10, 20, 50][rint(0, 2)]}`, token: userToken(2) };
  } },
  { id: 'free_search', name: 'GET /rooms (поиск свободных на интервал)', gen: () => {
    const day = randomWorkday(); const h = rint(8, 19);
    return { method: 'GET', url: `/api/v1/rooms?from=${day}T${pad(h)}:00&to=${day}T${pad(h + 1)}:00&minCapacity=${rint(2, 12)}`, token: userToken(2) };
  } },
  { id: 'schedule', name: 'GET /rooms/{id}/schedule', gen: () => ({ method: 'GET', url: `/api/v1/rooms/${rint(1, ROOMS)}/schedule?date=${randomWorkday()}`, token: userToken(2) }) },
  { id: 'my', name: 'GET /bookings/my', gen: () => { const u = rint(2, USERS + 1); return { method: 'GET', url: '/api/v1/bookings/my', token: userToken(u) }; } },
  { id: 'invitations', name: 'GET /bookings/invitations', gen: () => { const u = rint(2, USERS + 1); return { method: 'GET', url: '/api/v1/bookings/invitations', token: userToken(u) }; } },
  { id: 'notifications', name: 'GET /notifications', gen: () => { const u = rint(2, USERS + 1); return { method: 'GET', url: '/api/v1/notifications', token: userToken(u) }; } },
  { id: 'create', name: 'POST /bookings (создание брони)', fixed: 10000, gen: () => { const b = nextBooking(); return { method: 'POST', url: '/api/v1/bookings', token: b.token, body: b.body }; } },
  { id: 'stats', name: 'GET /admin/stats (статистика)', gen: () => ({ method: 'GET', url: '/api/v1/admin/stats', token: adminToken }) },
  { id: 'mixed', name: 'Смешанная нагрузка (60% комнаты, 20% расписание, 10% мои, 5% поиск, 5% запись)', gen: () => {
    const r = rnd();
    if (r < 0.6) return SCENARIOS[1].gen();
    if (r < 0.8) return SCENARIOS[3].gen();
    if (r < 0.9) return SCENARIOS[4].gen();
    if (r < 0.95) return SCENARIOS[2].gen();
    return SCENARIOS[7].gen();
  } },
];

const agent = new http.Agent({ keepAlive: true, maxSockets: CONC });
function call(port, { method, url, token, body }) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port, path: url, method, agent, headers: {
      ...(token && { Authorization: `Bearer ${token}` }),
      ...(payload && { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }),
    } }, (res) => {
      let bytes = 0;
      res.on('data', (c) => { bytes += c.length; });
      res.on('end', () => resolve({ status: res.statusCode, bytes }));
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function measure(port, scenario, seconds, record) {
  const lat = []; let errors = 0; let bytes = 0; let issued = 0; const codes = {};
  const t0all = performance.now();
  const deadline = Date.now() + seconds * 1000;
  // сценарии записи ограничены числом запросов (иначе закончатся пользователи и слоты), остальные — временем
  const more = () => (scenario.fixed && record ? issued < scenario.fixed : Date.now() < deadline);
  async function worker() {
    while (more()) {
      issued++;
      const rq = scenario.gen();
      const t0 = performance.now();
      const res = await call(port, rq);
      if (record) { lat.push(performance.now() - t0); bytes += res.bytes; }
      if (res.status >= 400) { errors++; codes[res.status] = (codes[res.status] || 0) + 1; }
    }
  }
  await Promise.all(Array.from({ length: CONC }, worker));
  return { lat, errors, codes, bytes, elapsed: (performance.now() - t0all) / 1000 };
}

(async () => {
  if (!fs.existsSync(DATASET)) throw new Error(`Нет набора данных ${DATASET}; создайте: node scripts/perf/dataset.js ${DATASET}`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meetroom-perf-'));
  const dbFile = path.join(dir, 'perf.db');
  fs.copyFileSync(DATASET, dbFile);

  const child = fork(path.join(__dirname, 'server.js'), [], { env: { ...process.env, APP_DIR, DB_FILE: dbFile, JWT_SECRET: SECRET } });
  const ask = (msg) => new Promise((resolve) => { child.once('message', resolve); child.send(msg); });
  const ready = await new Promise((resolve, reject) => { child.once('message', resolve); child.once('exit', (c) => reject(new Error(`сервер завершился: ${c}`))); });
  const idle = await ask('usage');
  console.log(`# ${LABEL}: приложение ${APP_DIR}; открытие БД и миграции: ${ready.openMs.toFixed(0)} мс; RSS после старта: ${(idle.rss / 1048576).toFixed(0)} МБ`);
  console.log(`# Нагрузка: ${CONC} параллельных клиентов, ${SECONDS} с на сценарий\n`);

  const rows = [];
  for (const sc of SCENARIOS) {
    if (ONLY && !ONLY.includes(sc.id)) continue;
    if (!sc.fixed) await measure(ready.port, sc, 1, false); // прогрев (для записи — не нужен)
    const before = await ask('usage');
    const { lat, errors, codes, bytes, elapsed } = await measure(ready.port, sc, SECONDS, true);
    const after = await ask('usage');
    lat.sort((a, b) => a - b);
    const row = {
      id: sc.id, name: sc.name, requests: lat.length, rps: Math.round(lat.length / elapsed),
      p50: Number(pct(lat, 50).toFixed(2)), p95: Number(pct(lat, 95).toFixed(2)), p99: Number(pct(lat, 99).toFixed(2)),
      errors, errorCodes: codes, cpuMsPerReq: Number(((after.cpuMs - before.cpuMs) / lat.length).toFixed(3)),
      rssMb: Math.round(after.rss / 1048576), bytesPerReq: Math.round(bytes / lat.length),
    };
    rows.push(row);
    console.log(`| ${row.name} | ${row.rps} | ${row.p50} | ${row.p95} | ${row.p99} | ${row.cpuMsPerReq} | ${row.rssMb} | ${row.errors} |`);
  }
  const out = { label: LABEL, appDir: APP_DIR, concurrency: CONC, seconds: SECONDS, openMs: ready.openMs, idleRssMb: Math.round(idle.rss / 1048576), node: process.version, rows };
  if (process.env.PERF_OUT) fs.writeFileSync(process.env.PERF_OUT, JSON.stringify(out, null, 2));
  child.send('stop');
  agent.destroy();
  setTimeout(() => { fs.rmSync(dir, { recursive: true, force: true }); process.exit(0); }, 500);
})().catch((e) => { console.error(e); process.exit(1); });
