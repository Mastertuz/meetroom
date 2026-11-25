'use strict';

const { openDatabase, seed } = require('../src/db');
const { createApp } = require('../src/app');
const { loadConfig } = require('../src/config');
const { MOCK_ADMIN } = require('./fixtures/mock-data');
const { once } = require('node:events');

/** Поднимает приложение на случайном порту с mock-БД в памяти и фиксированным временем. */
async function startTestServer({ now = new Date(2026, 8, 21, 9, 0), overrides = {} } = {}) {
  let current = now;
  const config = { ...loadConfig({ NODE_ENV: 'test' }), ...MOCK_ADMIN, logRequests: false, logErrors: false, ...overrides };
  const db = openDatabase(':memory:');
  seed(db, config);
  const app = createApp({ db, config, clock: () => current });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;

  async function request(method, url, { body, token, headers: extra } = {}) {
    const headers = { ...extra };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(base + url, {
      method, headers, body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)),
    });
    const text = await res.text();
    return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null };
  }

  const close = () => new Promise((resolve) => server.close(() => { db.close(); resolve(); }));
  const advance = (seconds) => { current = new Date(current.getTime() + seconds * 1000); };
  return { base, db, config, request, close, advance, ctx: app.locals.ctx };
}

module.exports = { startTestServer };
