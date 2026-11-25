'use strict';

// ПР21: клиент API и хранилище состояния проверяются без браузера — fetch подставной.
const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { startTestServer } = require('../helpers');

const load = (f) => import(pathToFileURL(path.join(__dirname, '..', '..', 'public', 'js', f)));

const json = (status, body = {}, headers = {}) => new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

describe('Клиент API: сеть, повторы, обновление сессии', () => {
  let createClient; let calls; let events; let pauses;
  beforeEach(async () => { ({ createClient } = await load('api.js')); calls = []; events = []; pauses = []; });

  /** Сервер-заглушка: handler(url, opts, номер вызова) → Response или исключение. */
  const make = (handler, opts = {}) => createClient({
    fetch: async (url, o) => { calls.push({ url, method: o.method, headers: o.headers, body: o.body }); return handler(url, o, calls.length); },
    sleep: async (ms) => { pauses.push(ms); },
    onSession: (u) => events.push(['session', u?.id ?? null]), onExpired: () => events.push(['expired']), onOnline: (v) => events.push(['online', v]),
    ...opts,
  });

  it('собирает адрес и заголовки, пропускает пустые параметры', async () => {
    const c = make(() => json(200, { ok: 1 }, { ETag: 'W/"1"' }));
    c.setSession({ token: 'T', user: { id: 5 } });
    const data = await c.request('POST', '/x', { body: { a: 1 }, query: { q: '', n: 0, f: false, s: 'б' }, idempotencyKey: 'k-1', etag: 'E' });
    assert.equal(calls[0].url, '/api/v1/x?n=0&s=%D0%B1');
    assert.deepEqual([calls[0].headers.Authorization, calls[0].headers['Idempotency-Key'], calls[0].headers['If-Match'], calls[0].body], ['Bearer T', 'k-1', 'E', '{"a":1}']);
    assert.deepEqual([data.ok, data.etag], [1, 'W/"1"']);
  });

  it('GET повторяется при 503 и обрыве с растущей паузой', async () => {
    const c = make((u, o, n) => { if (n === 1) throw new TypeError('обрыв'); return n === 2 ? json(503) : json(200, { ok: 1 }); });
    assert.equal((await c.request('GET', '/x')).ok, 1);
    assert.deepEqual(pauses, [300, 900]);
  });

  it('POST без ключа идемпотентности не повторяется, с ключом — повторяется', async () => {
    const c = make(() => json(503, { error: { message: 'занят', code: 'BUSY' } }));
    await assert.rejects(c.request('POST', '/x', { body: {} }), { status: 503, code: 'BUSY' });
    assert.equal(calls.length, 1);
    await assert.rejects(c.request('POST', '/x', { body: {}, idempotencyKey: 'key-12345' }), { status: 503 });
    assert.equal(calls.length, 4);
  });

  it('ошибки 4xx не повторяются и передают код, номер запроса и подробности', async () => {
    const c = make(() => json(409, { error: { code: 'BOOKING_OVERLAP', message: 'занято', requestId: 'r-1', details: { busyDates: ['2026-09-29'] } } }));
    await assert.rejects(c.request('GET', '/x'), { status: 409, code: 'BOOKING_OVERLAP', requestId: 'r-1', details: { busyDates: ['2026-09-29'] } });
    assert.equal(calls.length, 1);
  });

  it('429 подсказывает, через сколько повторить; 204 — null; не JSON — понятная ошибка', async () => {
    await assert.rejects(make(() => json(429, {}, { 'Retry-After': '7' })).request('POST', '/x'), /через 7 с/);
    assert.equal(await make(() => json(204)).request('DELETE', '/x'), null);
    await assert.rejects(make(() => new Response('<html>', { status: 500 })).request('POST', '/x'), /Ошибка 500/);
  });

  it('истёкший access-токен обновляется один раз, запрос повторяется с новым токеном', async () => {
    const c = make((url, o) => {
      if (url.endsWith('/auth/refresh')) return json(200, { token: 'NEW', user: { id: 1 } });
      return o.headers.Authorization === 'Bearer NEW' ? json(200, { ok: 1 }) : json(401);
    });
    c.setSession({ token: 'OLD', user: { id: 1 } });
    const results = await Promise.all([1, 2, 3, 4, 5].map(() => c.request('GET', '/x')));
    assert.ok(results.every((r) => r.ok === 1));
    assert.equal(calls.filter((x) => x.url.endsWith('/auth/refresh')).length, 1, 'пять запросов — одно обновление');
  });

  it('сессия завершена: состояние очищается, вызывается onExpired', async () => {
    const c = make(() => json(401));
    c.setSession({ token: 'OLD', user: { id: 1 } });
    await assert.rejects(c.request('GET', '/x'), { status: 401 });
    assert.deepEqual(events.filter(([k]) => k !== 'online'), [['session', 1], ['session', null], ['expired']]);
    assert.equal(c.hasSession(), false);
  });

  it('нет сети во время обновления — пользователь не теряет вход', async () => {
    const c = make((url) => { if (url.endsWith('/auth/refresh')) throw new TypeError('обрыв'); return json(401); });
    c.setSession({ token: 'OLD', user: { id: 1 } });
    await assert.rejects(c.request('GET', '/x'), { code: 'NETWORK' });
    assert.equal(c.hasSession(), true);
    assert.ok(events.some(([k, v]) => k === 'online' && v === false));
  });

  it('неверный пароль на входе не запускает обновление сессии', async () => {
    const c = make(() => json(401, { error: { message: 'Неверный email или пароль' } }));
    await assert.rejects(c.request('POST', '/auth/login', { body: {} }), /Неверный email/);
    assert.equal(calls.length, 1);
  });

  it('тайм-аут и отмена различаются', async () => {
    const hang = (url, o) => new Promise((_, reject) => { o.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))); });
    await assert.rejects(make(hang, { timeoutMs: 20 }).request('POST', '/x'), { code: 'TIMEOUT' });
    const ctl = new AbortController();
    const p = make(hang).request('GET', '/x', { signal: ctl.signal });
    ctl.abort();
    await assert.rejects(p, { code: 'CANCELLED' });
  });

  it('ключ идемпотентности уникален', async () => {
    const { newKey } = await load('api.js');
    assert.notEqual(newKey(), newKey());
    assert.match(newKey(), /^[A-Za-z0-9_.:-]{8,100}$/);
  });
});

describe('Хранилище состояния', () => {
  it('оповещает только об изменившихся ключах, отписка работает', async () => {
    const { createStore } = await load('store.js');
    const s = createStore({ a: 1, b: 1 });
    const log = [];
    const off = s.subscribe('a', (v, prev) => log.push([v, prev]));
    s.set({ a: 1 }); s.set({ b: 2 }); s.set({ a: 2 });
    off();
    s.set({ a: 3 });
    assert.deepEqual(log, [[2, 1]]);
    assert.equal(s.get('a'), 3);
  });
});

describe('Клиент ↔ настоящий сервер', () => {
  it('вход → истечение access-токена → прозрачное обновление через cookie → выход', async () => {
    const { createClient } = await load('api.js');
    const srv = await startTestServer({ overrides: { jwtTtlSeconds: 1 } });
    let cookie = '';
    const users = [];
    const c = createClient({
      fetch: async (url, o) => {
        const res = await fetch(srv.base + url, { ...o, headers: { ...o.headers, ...(cookie && { Cookie: cookie }) } });
        const set = res.headers.get('set-cookie');
        if (set) cookie = set.split(';')[0];
        return res;
      },
      onSession: (u) => users.push(u?.name ?? null),
    });
    c.setSession(await c.request('POST', '/auth/register', { body: { email: 'e2e@mock.test', name: 'Елена Сквозная', password: 'Password123' } }));
    await new Promise((r) => { setTimeout(r, 2100); }); // access-токен истёк
    assert.equal((await c.request('GET', '/auth/me')).user.name, 'Елена Сквозная');
    await c.request('POST', '/auth/logout');
    await assert.rejects(c.request('GET', '/auth/me'), { status: 401 });
    assert.equal(users.at(-1), null);
    await srv.close();
  });
});
