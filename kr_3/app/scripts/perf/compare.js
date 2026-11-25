'use strict';

// Сводит результаты нескольких запусков bench.js в таблицу «до / после» (медиана по повторам).
// Использование: node scripts/perf/compare.js <метка> до1.json до2.json ... -- после1.json после2.json ...
// Пример: node scripts/perf/compare.js 1m /tmp/out/before-1m-1.json /tmp/out/before-1m-2.json -- /tmp/out/after-1m-1.json
const fs = require('node:fs');

const [title, ...rest] = process.argv.slice(2);
const sep = rest.indexOf('--');
if (!title || sep < 1 || sep === rest.length - 1) {
  console.error('Использование: compare.js <метка> до.json... -- после.json...');
  process.exit(2);
}
const load = (files) => files.map((f) => JSON.parse(fs.readFileSync(f, 'utf8')));
const before = load(rest.slice(0, sep));
const after = load(rest.slice(sep + 1));

const median = (arr) => { const s = [...arr].sort((a, b) => a - b); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const agg = (runs, id, key) => median(runs.map((r) => r.rows.find((x) => x.id === id)[key]));
const ids = before[0].rows.map((r) => r.id);
const names = Object.fromEntries(before[0].rows.map((r) => [r.id, r.name]));
const f = (n, d = 2) => (Math.abs(n) >= 100 ? Math.round(n) : Number(n.toFixed(d))).toString().replace('.', ',');
const ratio = (b, a) => (a > 0 ? `×${f(b / a, 1)}` : '—');

console.log(`### ${title}: повторов «до» — ${before.length}, «после» — ${after.length}; значения — медианы\n`);
console.log('| Сценарий | RPS до | RPS после | p50 до, мс | p50 после, мс | p95 до, мс | p95 после, мс | CPU мс/запрос до | после | Ускорение (p50) |');
console.log('|---|---|---|---|---|---|---|---|---|---|');
for (const id of ids) {
  const g = (runs, k) => agg(runs, id, k);
  console.log(`| ${names[id]} | ${f(g(before, 'rps'))} | ${f(g(after, 'rps'))} | ${f(g(before, 'p50'))} | ${f(g(after, 'p50'))} | ${f(g(before, 'p95'))} | ${f(g(after, 'p95'))} | ${f(g(before, 'cpuMsPerReq'), 3)} | ${f(g(after, 'cpuMsPerReq'), 3)} | ${ratio(g(before, 'p50'), g(after, 'p50'))} |`);
}
const rss = (runs) => median(runs.map((r) => Math.max(...r.rows.map((x) => x.rssMb))));
console.log(`\nОткрытие БД и миграции при старте, мс: до ${f(median(before.map((r) => r.openMs)))}, после ${f(median(after.map((r) => r.openMs)))}.`);
console.log(`RSS в простое, МБ: до ${f(median(before.map((r) => r.idleRssMb)))}, после ${f(median(after.map((r) => r.idleRssMb)))}; пик RSS под нагрузкой, МБ: до ${f(rss(before))}, после ${f(rss(after))}.`);
