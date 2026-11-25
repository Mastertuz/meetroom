'use strict';

// Документация API из одного источника — docs/openapi.yaml (ПР19):
//   public/docs/index.html — справочник на сайте (/docs/), docs/API.md — для репозитория, docs/postman_collection.json — для Postman.
// --check: файлы соответствуют спецификации (шаг CI).
const fs = require('node:fs');
const path = require('node:path');
const YAML = require('yaml');

const ROOT = path.join(__dirname, '..');
const spec = YAML.parse(fs.readFileSync(path.join(ROOT, 'docs', 'openapi.yaml'), 'utf8'));
const METHODS = ['get', 'post', 'put', 'patch', 'delete'];
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const deref = (o) => (o?.$ref ? o.$ref.slice(2).split('/').reduce((x, k) => x[k], spec) : o);

/** Пример значения по схеме — для справочника и Postman. */
function example(schema, depth = 0) {
  const s = deref(schema) ?? {};
  if (s.example !== undefined) return s.example;
  if (s.enum) return s.enum[0];
  if (s.allOf) return Object.assign({}, ...s.allOf.map((x) => example(x, depth)));
  if (s.type === 'object' || s.properties) return depth > 4 ? {} : Object.fromEntries(Object.entries(s.properties ?? {}).map(([k, v]) => [k, example(v, depth + 1)]));
  if (s.type === 'array') return depth > 4 ? [] : [example(s.items, depth + 1)];
  if (s.type === 'integer' || s.type === 'number') return s.minimum ?? 1;
  if (s.type === 'boolean') return true;
  const formats = { email: 'anna@corp.ru', date: '2026-12-01', 'date-time': '2026-12-01T10:00:00Z', uuid: '3f0c9a52-6e1b-4a0e-9d52-0d6b1d1d2f10' };
  return formats[s.format] ?? 'строка';
}

const ops = [];
for (const [p, item] of Object.entries(spec.paths)) {
  for (const m of METHODS.filter((x) => item[x])) {
    const op = item[m];
    const security = op.security ?? spec.security;
    ops.push({
      method: m.toUpperCase(), path: p, tag: op.tags[0], summary: op.summary, url: `${item.servers ? '' : '/api/v1'}${p}`,
      params: [...(item.parameters ?? []), ...(op.parameters ?? [])].map(deref),
      body: op.requestBody?.content['application/json'].schema,
      responses: Object.entries(op.responses).map(([code, r]) => ({ code, ...deref(r) })),
      access: security.length === 0 ? 'без входа' : security[0].refreshCookie ? 'cookie' : /\(admin|\badmin\)/.test(op.summary) ? 'администратор' : 'вход',
    });
  }
}
const byTag = spec.tags.map((t) => [t.name, ops.filter((o) => o.tag === t.name)]);
const NAMES = {
  auth: 'Вход и сессии', rooms: 'Комнаты', equipment: 'Оборудование', bookings: 'Бронирования', users: 'Пользователи', notifications: 'Уведомления',
  feedback: 'Отзывы', activity: 'Активность', admin: 'Администрирование', ops: 'Эксплуатация',
};
const successSchema = (o) => { const r = o.responses.find((x) => x.code.startsWith('2')); return r?.content?.['application/json']?.schema; };

// ---------- HTML ----------
const opHtml = (o) => `<details class="op" id="${o.method}${o.path.replace(/\W+/g, '-')}">
  <summary><span class="m ${o.method.toLowerCase()}">${o.method}</span> <code>${esc(o.url)}</code> <span>${esc(o.summary)}</span> <span class="tag">${o.access}</span></summary>
  ${o.params.length ? `<h4>Параметры</h4><table class="table"><tbody>${o.params.map((p) => `<tr><td><code>${esc(p.name)}</code></td><td>${{ path: 'в пути', query: 'в запросе', header: 'заголовок' }[p.in]}${p.required ? ', обязателен' : ''}</td><td>${esc(p.description ?? '')} ${esc(p.schema?.type ?? '')}</td></tr>`).join('')}</tbody></table>` : ''}
  ${o.body ? `<h4>Тело запроса</h4><pre>${esc(JSON.stringify(example(o.body), null, 2))}</pre>` : ''}
  <h4>Ответы</h4><ul>${o.responses.map((r) => `<li><code>${r.code}</code> ${esc(r.description)}</li>`).join('')}</ul>
  ${successSchema(o) ? `<pre>${esc(JSON.stringify(example(successSchema(o)), null, 2))}</pre>` : ''}
</details>`;
const mdInline = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/`(.+?)`/g, '<code>$1</code>');
const html = `<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark">
  <title>${esc(spec.info.title)} ${spec.info.version} — документация</title>
  <link rel="icon" href="/favicon.svg" type="image/svg+xml"><link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="/docs/docs.css">
</head>
<body>
<header class="topbar"><div class="brand"><span class="logo" aria-hidden="true"></span>MeetRoom API ${spec.info.version}</div><nav><a class="tab" href="/">Приложение</a><a class="tab" href="/api/openapi.yaml">openapi.yaml</a></nav></header>
<main>
<h1>Документация API</h1>
<div class="card">${spec.info.description.trim().split(/\n\s*\n/).map((x) => `<p>${mdInline(x.replace(/\n/g, ' '))}</p>`).join('')}<p>Операций: ${ops.length}. Создано автоматически из openapi.yaml.</p></div>
${byTag.map(([t, list]) => `<section class="card"><h2>${NAMES[t]}</h2>${list.map(opHtml).join('\n')}</section>`).join('\n')}
</main>
</body>
</html>
`;

// ---------- Markdown ----------
const md = `<!-- Создано автоматически: npm run docs:build. Не редактировать. -->
# ${spec.info.title} ${spec.info.version}

${spec.info.description.trim()}

${byTag.map(([t, list]) => `## ${NAMES[t]}\n\n| Метод | Адрес | Назначение | Доступ | Ответы |\n|---|---|---|---|---|\n${list.map((o) => `| ${o.method} | \`${o.url}\` | ${o.summary} | ${o.access} | ${o.responses.map((r) => r.code).join(', ')} |`).join('\n')}`).join('\n\n')}
`;

// ---------- Postman ----------
const postman = {
  info: { name: `${spec.info.title} ${spec.info.version}`, schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' },
  variable: [{ key: 'base', value: 'http://localhost:3000' }, { key: 'token', value: '' }],
  auth: { type: 'bearer', bearer: [{ key: 'token', value: '{{token}}', type: 'string' }] },
  item: byTag.map(([t, list]) => ({
    name: NAMES[t],
    item: list.map((o) => ({
      name: o.summary,
      ...(o.path === '/auth/login' && { event: [{ listen: 'test', script: { type: 'text/javascript', exec: ['pm.collectionVariables.set("token", pm.response.json().token);'] } }] }),
      request: {
        method: o.method, url: `{{base}}${o.url.replace(/\{(\w+)\}/g, ':$1')}`,
        ...(o.access === 'без входа' && { auth: { type: 'noauth' } }),
        ...(o.body && { header: [{ key: 'Content-Type', value: 'application/json' }], body: { mode: 'raw', raw: JSON.stringify(example(o.body), null, 2) } }),
      },
    })),
  })),
};

const outputs = { 'public/docs/index.html': html, 'docs/API.md': md, 'docs/postman_collection.json': `${JSON.stringify(postman, null, 2)}\n` };
let stale = 0;
for (const [file, text] of Object.entries(outputs)) {
  const abs = path.join(ROOT, file);
  if (process.argv.includes('--check')) {
    if (!fs.existsSync(abs) || fs.readFileSync(abs, 'utf8') !== text) { console.error(`${file} устарел: выполните npm run docs:build`); stale++; }
  } else {
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, text);
  }
}
if (stale) process.exit(1);
console.log(`Документация ${process.argv.includes('--check') ? 'актуальна' : 'создана'}: операций ${ops.length}, разделов ${byTag.length}`);
