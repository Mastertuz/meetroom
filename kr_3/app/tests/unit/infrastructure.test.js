'use strict';

// Модульные тесты новых частей: шина событий, журнал, метрики, статика, устройство, разрешения.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { EventBus } = require('../../src/events');
const { createLogger, redact } = require('../../src/logger');
const { Metrics } = require('../../src/metrics');
const { describeDevice } = require('../../src/security/device');
const { can, ROLES } = require('../../src/security/permissions');
const { staticAssets } = require('../../src/static');
const { readCookie } = require('../../src/http');
const { startTestServer } = require('../helpers');

describe('Шина событий', () => {
  it('вызывает подписчиков по типу и общих; ошибка одного не мешает другим', () => {
    const seen = []; const errors = [];
    const bus = new EventBus((e, type) => errors.push([e.message, type]));
    bus.on('a', () => { throw new Error('сбой'); }).on('a', (e) => seen.push(e.x)).on('*', (e) => seen.push(e.type));
    bus.emit('a', { x: 1 });
    bus.emit('b');
    assert.deepEqual(seen, [1, 'a', 'b']);
    assert.deepEqual(errors, [['сбой', 'a']]);
  });
});

describe('Журнал', () => {
  it('уровни, JSON в одну строку, секреты скрыты', () => {
    const lines = [];
    const log = createLogger({ level: 'info', write: (l) => lines.push(l), base: { app: 'x' } });
    log.debug('нет');
    log.warn('да', { password: 'p', nested: { refreshToken: 't', ok: [1, { cookie: 'c' }] } });
    assert.equal(lines.length, 1);
    const rec = JSON.parse(lines[0]);
    assert.deepEqual([rec.level, rec.msg, rec.app, rec.password, rec.nested.refreshToken, rec.nested.ok[1].cookie], ['warn', 'да', 'x', '[скрыто]', '[скрыто]', '[скрыто]']);
    assert.doesNotMatch(lines[0], /\n/);
  });
  it('уровень silent молчит, простые значения не изменяются', () => {
    createLogger({ level: 'silent', write: () => assert.fail('не должно писать') }).error('x');
    assert.equal(redact(null), null);
    assert.equal(redact(5), 5);
  });
  it('запросы пишутся с шаблоном маршрута и без строки запроса', async () => {
    const lines = [];
    const original = process.stdout.write;
    const srv = await startTestServer({ overrides: { logRequests: true } });
    process.stdout.write = (l) => { lines.push(String(l)); return true; };
    try {
      await srv.request('GET', '/api/v1/rooms?q=секретный-запрос');
      await srv.request('GET', '/api/v1/rooms/999');
    } finally { process.stdout.write = original; }
    await srv.close();
    const recs = lines.filter((l) => l.startsWith('{')).map((l) => JSON.parse(l)).filter((r) => r.msg === 'http');
    assert.deepEqual(recs.map((r) => [r.route, r.status, r.level]), [['/api/v1/rooms', 200, 'info'], ['/api/v1/rooms/:id', 404, 'warn']]);
    assert.ok(!lines.join('').includes(encodeURIComponent('секретный')));
  });
});

describe('Метрики', () => {
  it('события объявлены заранее нулём, запросы БД — по видам операций, медленные считаются', () => {
    const m = new Metrics({ version: '3.0.0' });
    m.observeQuery('  SELECT 1', 0.002);
    m.observeQuery('INSERT INTO x', 0.2);
    m.countEvent('booking.created');
    const text = m.render();
    assert.match(text, /meetroom_events_total\{event="user.locked"\} 0/);
    assert.match(text, /meetroom_events_total\{event="booking.created"\} 1/);
    assert.match(text, /db_query_duration_seconds_count\{op="select"\} 1/);
    assert.match(text, /db_query_duration_seconds_bucket\{op="insert",le="0.1"\} 0/);
    assert.match(text, /process_cpu_seconds_total \d/);
    assert.match(text, /meetroom_build_info\{version="3.0.0"/);
  });
  it('регресс Д-01: ошибки попадают в ряд со своим маршрутом, иначе оповещение о переборе паролей не сработает', async () => {
    const srv = await startTestServer({ overrides: { metricsToken: 'tok' } });
    await srv.request('POST', '/api/v1/auth/login', { body: { email: 'no@mock.test', password: 'x' } });
    await srv.request('GET', '/api/v1/rooms?minCapacity=abc');
    const text = await (await fetch(`${srv.base}/metrics`, { headers: { Authorization: 'Bearer tok' } })).text();
    await srv.close();
    assert.match(text, /http_requests_total\{method="POST",route="\/api\/v1\/auth\/login",status="401"\} 1/);
    assert.match(text, /route="\/api\/v1\/rooms",status="400"\} 1/);
    assert.doesNotMatch(text, /route=""|route="\/login"/);
  });
  it('медленный запрос БД попадает в счётчик', async () => {
    const srv = await startTestServer({ overrides: { slowQueryMs: 0, metricsToken: 'tok' } });
    await srv.request('GET', '/api/v1/rooms');
    assert.ok(srv.ctx.metrics.slowQueries > 0);
    await srv.close();
  });
});

describe('Устройство и разрешения', () => {
  it('класс устройства по User-Agent', () => {
    const cases = {
      'Mozilla/5.0 (Windows NT 10.0) Chrome/131 Safari/537 Edg/131.0': 'desktop/Edge',
      'Mozilla/5.0 (iPad; CPU OS 18_0) Safari/604': 'tablet/Safari',
      'Mozilla/5.0 (Linux; Android 15; Pixel) Chrome/131 Mobile Safari': 'mobile/Chrome',
      'Mozilla/5.0 (Linux; Android 15; Tab) Chrome/131 Safari': 'tablet/Chrome',
      'curl/8.7.1': 'bot/', '': 'unknown/',
      'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko Firefox/133.0': 'desktop/Firefox',
      'Mozilla/5.0 (Windows NT 10.0) Chrome/130 YaBrowser/24 Safari': 'desktop/Яндекс Браузер',
    };
    for (const [ua, want] of Object.entries(cases)) {
      const d = describeDevice(ua);
      assert.equal(`${d.device}/${d.browser}`, want, ua);
    }
  });
  it('роль администратора включает все права сотрудника; неизвестная роль и аноним прав не имеют', () => {
    for (const p of ROLES.user) assert.ok(ROLES.admin.has(p));
    assert.equal(can({ role: 'user' }, 'rooms:write'), false);
    assert.equal(can({ role: 'root' }, 'rooms:read'), false);
    assert.equal(can(undefined, 'rooms:read'), false);
  });
  it('cookie разбирается без внешней библиотеки', () => {
    const req = (cookie) => ({ headers: { cookie } });
    assert.equal(readCookie(req('a=1; mr_refresh=abc=; b'), 'mr_refresh'), 'abc=');
    assert.equal(readCookie(req('xmr_refresh=1'), 'mr_refresh'), undefined);
    assert.equal(readCookie({ headers: {} }, 'x'), undefined);
  });
});

describe('Статика: отпечатки, сжатие, клиентский кэш', () => {
  it('ссылки получают ?v=, такой адрес неизменяем, HTML перепроверяется', async () => {
    const srv = await startTestServer();
    const html = await (await fetch(`${srv.base}/`)).text();
    const [, url] = /src="(\/?js\/app\.js\?v=[0-9a-f]{10})"/.exec(html);
    const asset = await fetch(new URL(url, `${srv.base}/`));
    const js = await asset.text();
    assert.equal(asset.headers.get('cache-control'), 'public, max-age=31536000, immutable');
    assert.match(js, /from '\.\/api\.js\?v=[0-9a-f]{10}'/, 'импорты модулей тоже с отпечатком');
    const page = await fetch(`${srv.base}/`);
    await page.text();
    assert.equal(page.headers.get('cache-control'), 'no-cache');
    const again = await fetch(`${srv.base}/`, { headers: { 'If-None-Match': page.headers.get('etag') } });
    assert.equal(again.status, 304);
    const stale = await fetch(`${srv.base}/js/app.js?v=0000000000`);
    await stale.text();
    assert.equal(stale.headers.get('cache-control'), 'no-cache', 'чужой отпечаток не кэшируется навсегда');
    assert.equal((await fetch(`${srv.base}/`, { method: 'HEAD' })).status, 200);
    assert.equal((await fetch(`${srv.base}/`, { method: 'POST' })).status, 404);
    await srv.close();
  });
  it('отпечаток меняется при изменении зависимости; brotli и gzip распаковываются в исходный файл', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meetroom-static-'));
    const build = (dep) => {
      fs.writeFileSync(path.join(dir, 'dep.js'), dep);
      fs.writeFileSync(path.join(dir, 'main.js'), `import { x } from './dep.js';\n${'// заполнение\n'.repeat(50)}`);
      fs.writeFileSync(path.join(dir, 'index.html'), '<script src="main.js"></script><a href="нет.js">');
      return staticAssets(dir);
    };
    const get = (mw, url, enc) => {
      const headers = {};
      const res = { set(k, v) { if (typeof k === 'string') headers[k] = v; else Object.assign(headers, k); return res; }, get: (k) => headers[k], status() { return res; }, end(b) { res.body = b; } };
      const u = new URL(url, 'http://x');
      mw({ method: 'GET', path: u.pathname, get: () => undefined, query: Object.fromEntries(u.searchParams), fresh: false, acceptsEncodings: () => enc }, res, () => { res.body = 'next'; });
      return { headers, body: res.body };
    };
    const one = build('export const x = 1;');
    const html1 = String(get(one, '/', 'identity').body);
    const html2 = String(get(build('export const x = 2;'), '/', 'identity').body);
    assert.notEqual(html1, html2);
    const plain = get(one, '/main.js', 'identity');
    assert.deepEqual(zlib.brotliDecompressSync(get(one, '/main.js', 'br').body), plain.body);
    assert.deepEqual(zlib.gunzipSync(get(one, '/main.js', 'gzip').body), plain.body);
    assert.equal(get(one, '/нет', 'br').body, 'next');
    fs.rmSync(dir, { recursive: true });
  });
});
