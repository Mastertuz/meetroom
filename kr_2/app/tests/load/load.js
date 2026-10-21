'use strict';

// Нагрузочный тест без внешних зависимостей: N параллельных «виртуальных пользователей»
// в течение заданного времени шлют запросы, считаем RPS и перцентили задержки.
// Запуск: npm run test:load   (параметры: LOAD_SECONDS, LOAD_CONCURRENCY)

const { startTestServer } = require('../helpers');

const SECONDS = Number(process.env.LOAD_SECONDS) || 5;
const CONCURRENCY = Number(process.env.LOAD_CONCURRENCY) || 50;
const DAY = '2026-09-22';

const percentile = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];

async function run(name, srv, makeRequest) {
  const latencies = [];
  let errors = 0;
  const deadline = Date.now() + SECONDS * 1000;

  async function worker(i) {
    while (Date.now() < deadline) {
      const t0 = performance.now();
      const res = await makeRequest(i);
      latencies.push(performance.now() - t0);
      if (res.status >= 400) errors++;
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, (_, i) => worker(i)));

  latencies.sort((a, b) => a - b);
  const row = {
    'Сценарий': name,
    'Запросов': latencies.length,
    'RPS': Math.round(latencies.length / SECONDS),
    'p50, мс': percentile(latencies, 50).toFixed(2),
    'p95, мс': percentile(latencies, 95).toFixed(2),
    'p99, мс': percentile(latencies, 99).toFixed(2),
    'Ошибок': errors,
  };
  console.log(`  ${name}: ${row.RPS} RPS, p95 = ${row['p95, мс']} мс`);
  return row;
}

async function prepare(srv) {
  const admin = await srv.request('POST', '/api/v1/auth/login', {
    body: { email: srv.config.adminEmail, password: srv.config.adminPassword },
  });
  const token = admin.body.token;
  // наполняем БД: 50 комнат и ~500 броней, чтобы запросы были не «пустыми»
  for (let r = 0; r < 50; r++) {
    srv.db.prepare('INSERT INTO rooms (name, capacity, floor, has_projector) VALUES (?, ?, ?, ?)')
      .run(`Комната ${r}`, 2 + (r % 20), r % 10, r % 2);
  }
  const insert = srv.db.prepare('INSERT INTO bookings (room_id, user_id, title, start_at, end_at) VALUES (?, 1, ?, ?, ?)');
  for (let d = 22; d <= 30; d++) {
    for (let room = 1; room <= 54; room++) {
      insert.run(room, 'Нагрузка', `2026-09-${d} ${String(8 + (room % 12)).padStart(2, '0')}:00`,
        `2026-09-${d} ${String(9 + (room % 12)).padStart(2, '0')}:00`);
    }
  }
  return token;
}

(async () => {
  const overrides = { apiRateLimitPerMinute: 1e9, loginMaxAttempts: 1e9 };
  console.log(`Нагрузочный тест: ${CONCURRENCY} параллельных клиентов, ${SECONDS} с на сценарий\n`);
  const rows = [];

  for (const [label, cacheTtlMs] of [['с кэшем', 30_000], ['без кэша', -1]]) {
    const srv = await startTestServer({ overrides: { ...overrides, cacheTtlMs } });
    const token = await prepare(srv);
    console.log(`Сервер ${label}:`);
    rows.push(await run(`GET /api/v1/rooms (${label})`, srv, () => srv.request('GET', '/api/v1/rooms?minCapacity=4')));
    rows.push(await run(`GET /schedule (${label})`, srv,
      (i) => srv.request('GET', `/api/v1/rooms/${1 + (i % 50)}/schedule?date=${DAY}`, { token })));
    if (label === 'с кэшем') {
      rows.push(await run('GET поиск свободных комнат', srv,
        () => srv.request('GET', `/api/v1/rooms?from=${DAY}T10:00&to=${DAY}T11:00&minCapacity=4`)));
      const login = () => srv.request('POST', '/api/v1/auth/login', {
        body: { email: srv.config.adminEmail, password: srv.config.adminPassword },
      });
      rows.push(await run('POST /api/v1/auth/login (scrypt)', srv, login));
      // 5 клиентов логинятся, 45 читают список комнат: проверяем, что тяжёлый scrypt не тормозит чтение
      rows.push(await run('Смешанная: 10% login + 90% GET', srv,
        (i) => (i % 10 === 0 ? login() : srv.request('GET', '/api/v1/rooms?minCapacity=4'))));
    }
    await srv.close();
  }
  console.log('');
  console.table(rows);
})();
