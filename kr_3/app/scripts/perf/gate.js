'use strict';

// Порог производительности для конвейера (ПР27): короткий замер на 20 000 броней; выход за порог — ошибка сборки.
// Пороги взяты с запасом ~10× к измеренному, чтобы ловить качественные регрессии (полный просмотр таблицы, N+1), а не шум машины.
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const LIMITS_P95_MS = { free_search: 60, schedule: 20, my: 20, invitations: 20, create: 80, stats: 50 };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meetroom-gate-'));
const ds = path.join(dir, 'ds.db');
const out = path.join(dir, 'out.json');
const env = { ...process.env, DATASET: ds, PERF_OUT: out, PERF_SECONDS: '1', PERF_ONLY: Object.keys(LIMITS_P95_MS).join(','), NODE_NO_WARNINGS: '1' };
execFileSync('node', [path.join(__dirname, 'dataset.js'), ds, '20000'], { env, stdio: 'ignore' });
execFileSync('node', [path.join(__dirname, 'bench.js')], { env, stdio: 'ignore' });
const { rows } = JSON.parse(fs.readFileSync(out, 'utf8'));
fs.rmSync(dir, { recursive: true, force: true });

const bad = rows.filter((r) => r.p95 > LIMITS_P95_MS[r.id]);
for (const r of rows) console.log(`  ${r.p95 > LIMITS_P95_MS[r.id] ? 'ПРЕВЫШЕН' : 'OK'}  ${r.name}: p95 ${r.p95} мс (порог ${LIMITS_P95_MS[r.id]}), ${r.rps} запросов/с`);
process.exit(bad.length ? 1 : 0);
