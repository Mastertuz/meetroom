'use strict';

// Дочерний процесс для замеров: запускает приложение из APP_DIR на заданной БД и отвечает на IPC-запросы
// об использовании ресурсов (CPU, память). Код приложения не изменяется — вся обвязка только в каталоге perf.
const path = require('node:path');

const APP_DIR = path.resolve(process.env.APP_DIR);
const { loadConfig } = require(path.join(APP_DIR, 'src', 'config'));
const { openDatabase, seed } = require(path.join(APP_DIR, 'src', 'db'));
const { createApp } = require(path.join(APP_DIR, 'src', 'app'));

const config = {
  ...loadConfig({ ...process.env, NODE_ENV: 'test', LOG_REQUESTS: '0', JWT_SECRET: process.env.JWT_SECRET, API_RATE_LIMIT: '1000000000', LOGIN_MAX_ATTEMPTS: '1000000' }),
  logErrors: false,
};
config.apiRateLimitPerMinute = 1e9;
const t0 = performance.now();
const db = openDatabase(process.env.DB_FILE);
seed(db, config);
if (db.prepare(`SELECT 1 FROM sqlite_master WHERE name = 'sessions'`).get()) {
  db.exec(`INSERT OR IGNORE INTO sessions (id, user_id, created_at, last_used_at, expires_at)
           SELECT printf('00000000-0000-4000-8000-%012d', id), id, unixepoch(), unixepoch(), unixepoch() + 86400 FROM users`);
}
const openMs = performance.now() - t0;
const server = createApp({ db, config }).listen(0, '127.0.0.1', () => {
  process.send({ ready: true, port: server.address().port, openMs, pid: process.pid });
});
process.on('message', (m) => {
  if (m === 'usage') {
    const c = process.cpuUsage();
    const mem = process.memoryUsage();
    process.send({ cpuMs: (c.user + c.system) / 1000, rss: mem.rss, heapUsed: mem.heapUsed });
  }
  if (m === 'stop') server.close(() => { db.close(); process.exit(0); });
});
