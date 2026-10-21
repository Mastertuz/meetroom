'use strict';

// Нагрузочный тест развёрнутого стенда (через nginx, TLS, реальные лимиты).
// Запуск: BASE_URL=https://localhost:8443 ADMIN_EMAIL=... ADMIN_PASSWORD=... npm run test:load:remote
// Параметры: LOAD_SECONDS (по умолчанию 10), LOAD_CONCURRENCY (по умолчанию 20).
// Для самоподписанного сертификата: NODE_TLS_REJECT_UNAUTHORIZED=0 (только для стенда!).

const BASE = process.env.BASE_URL || 'http://localhost:3000';
const SECONDS = Number(process.env.LOAD_SECONDS) || 10;
const CONCURRENCY = Number(process.env.LOAD_CONCURRENCY) || 20;

const percentile = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];

async function scenario(name, call) {
  const latencies = [];
  const codes = new Map();
  const deadline = Date.now() + SECONDS * 1000;
  await Promise.all(Array.from({ length: CONCURRENCY }, async (_, i) => {
    while (Date.now() < deadline) {
      const t0 = performance.now();
      let status;
      try { const r = await call(i); status = r.status; await r.arrayBuffer(); } catch { status = 'ERR'; }
      latencies.push(performance.now() - t0);
      codes.set(status, (codes.get(status) || 0) + 1);
    }
  }));
  latencies.sort((a, b) => a - b);
  const ok = codes.get(200) || 0;
  return {
    'Сценарий': name,
    'Запросов': latencies.length,
    'RPS': Math.round(latencies.length / SECONDS),
    'p50, мс': percentile(latencies, 50).toFixed(1),
    'p95, мс': percentile(latencies, 95).toFixed(1),
    'p99, мс': percentile(latencies, 99).toFixed(1),
    '200 OK': ok,
    'Другие коды': [...codes].filter(([c]) => c !== 200).map(([c, n]) => `${c}×${n}`).join(' ') || '—',
  };
}

(async () => {
  console.log(`Стенд: ${BASE}, ${CONCURRENCY} клиентов, ${SECONDS} с на сценарий\n`);
  const rows = [];
  rows.push(await scenario('GET /api/health', () => fetch(`${BASE}/api/health`)));
  rows.push(await scenario('GET /api/v1/rooms', () => fetch(`${BASE}/api/v1/rooms?limit=20`)));
  rows.push(await scenario('GET /api/v1/rooms?equipment=projector', () => fetch(`${BASE}/api/v1/rooms?equipment=projector&sort=-capacity`)));
  rows.push(await scenario('GET статика (index.html)', () => fetch(`${BASE}/`)));
  console.table(rows);
})();
