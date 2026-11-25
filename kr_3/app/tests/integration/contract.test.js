'use strict';

// Контрактный тест: документация OpenAPI и реальные маршруты не должны расходиться.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startTestServer } = require('../helpers');

const ROOT = path.join(__dirname, '..', '..');
const METHODS = ['get', 'post', 'put', 'patch', 'delete'];
// префиксы монтирования из src/routes/index.js
const MOUNTS = { auth: '/auth', rooms: '/rooms', equipment: '/equipment', bookings: '/bookings', users: '/users', notifications: '/notifications',
  feedback: '/feedback', activity: '/activity', admin: '/admin' };

/** Минимальный разбор нашего openapi.yaml: пути (2 пробела) и методы (4 пробела). */
function documentedOperations() {
  const ops = new Set();
  let current = null;
  let inPaths = false;
  for (const line of fs.readFileSync(path.join(ROOT, 'docs', 'openapi.yaml'), 'utf8').split('\n')) {
    if (/^paths:/.test(line)) { inPaths = true; continue; }
    if (!inPaths) continue;
    const p = /^ {2}(\/\S*):\s*$/.exec(line);
    if (p) { current = p[1]; continue; }
    const m = /^ {4}(get|post|put|patch|delete):\s*$/.exec(line);
    if (m && current) ops.add(`${m[1].toUpperCase()} ${current}`);
  }
  return ops;
}

/** Реальные маршруты из исходников: router.<method>('<path>') в каждом файле routes/. */
function implementedOperations() {
  const ops = new Set();
  for (const [file, mount] of Object.entries(MOUNTS)) {
    const src = fs.readFileSync(path.join(ROOT, 'src', 'routes', `${file}.js`), 'utf8');
    for (const m of src.matchAll(/router\.(get|post|put|patch|delete)\(\s*'([^']*)'/g)) {
      const sub = m[2] === '/' ? '' : m[2].replace(/:(\w+)/g, '{$1}');
      ops.add(`${m[1].toUpperCase()} ${mount}${sub}`);
    }
  }
  return ops;
}

describe('Контракт OpenAPI ↔ реализация', () => {
  const documented = documentedOperations();
  const implemented = implementedOperations();
  const service = new Set(['GET /api/health', 'GET /api/ready', 'GET /metrics']);

  it('каждый маршрут из кода описан в openapi.yaml', () => {
    const missing = [...implemented].filter((o) => !documented.has(o));
    assert.deepEqual(missing, [], `не описаны в документации: ${missing.join(', ')}`);
  });

  it('каждая операция из openapi.yaml реализована', () => {
    const extra = [...documented].filter((o) => !implemented.has(o) && !service.has(o));
    assert.deepEqual(extra, [], `описаны, но не реализованы: ${extra.join(', ')}`);
  });

  it('документ содержит заметное число операций', () => {
    assert.ok(documented.size >= 28, `найдено ${documented.size}`);
    assert.ok(METHODS.length === 5);
  });

  describe('живая проверка: описанные маршруты отвечают (не 404 «Маршрут не найден»)', () => {
    let srv; let token;
    before(async () => {
      srv = await startTestServer({ overrides: { metricsToken: 'tok-for-metrics', loginMaxAttempts: 1000 } });
    });
    after(() => srv.close());

    it('все операции доступны по документированным адресам', async () => {
      for (const op of documented) {
        const [method, p] = op.split(' ');
        token = (await srv.request('POST', '/api/v1/auth/login', { // своя сессия на операцию: выход не мешает следующим проверкам
          body: { email: srv.config.adminEmail, password: srv.config.adminPassword },
        })).body.token;
        const url = (p.startsWith('/api') || p === '/metrics' ? p : `/api/v1${p}`).replace(/\{id\}/g, '1');
        const hasBody = ['POST', 'PUT', 'PATCH'].includes(method);
        const res = await fetch(srv.base + url, {
          method,
          headers: { Authorization: `Bearer ${token}`, ...(hasBody && { 'Content-Type': 'application/json' }) },
          body: hasBody ? '{}' : undefined,
        });
        const text = await res.text();
        const routeMissing = res.status === 404 && text.includes('Маршрут не найден');
        assert.equal(routeMissing, false, `${op} → ${res.status} ${text}`);
        assert.notEqual(res.status, 500, `${op} вернул 500`);
      }
    });
  });
});
