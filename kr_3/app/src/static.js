'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.json': 'application/json; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
  '.yaml': 'application/yaml; charset=utf-8',
};
const REF_RE = /((?:src|href)=")(\/?[\w./-]+\.(?:js|css|svg))(")/g;
const IMPORT_RE = /(from\s+'|import\(')(\.\/[\w./-]+\.js)(')/g;

/**
 * Статика с клиентским кэшем (ПР23). При старте файлы читаются в память, ссылки в HTML и импорты модулей получают
 * отпечаток содержимого (?v=…). Адрес с отпечатком меняется вместе с файлом, поэтому его можно кэшировать «навсегда»
 * (immutable), в том числе на CDN; HTML всегда перепроверяется по ETag. Тела заранее сжаты gzip и brotli:
 * сжатие делается один раз на самом сильном уровне, а не на каждый запрос.
 */
function staticAssets(root) {
  const files = new Map();
  for (const rel of fs.readdirSync(root, { recursive: true })) {
    const abs = path.join(root, rel);
    if (fs.statSync(abs).isFile()) files.set(`/${rel.split(path.sep).join('/')}`, { body: fs.readFileSync(abs) });
  }
  const hash = (buf) => crypto.createHash('sha256').update(buf).digest('hex').slice(0, 10);
  const text = (f) => f.body.toString('utf8');
  const resolve = (from, ref) => (ref.startsWith('/') ? ref : path.posix.join(path.posix.dirname(from), ref));

  // Отпечаток модуля учитывает отпечатки его импортов (рекурсивно): изменение зависимости меняет адрес и у того, кто её импортирует
  function fingerprint(url, stack = []) {
    const f = files.get(url);
    if (!f || f.version || stack.includes(url)) return f?.version;
    if (url.endsWith('.js')) {
      f.body = Buffer.from(text(f).replace(IMPORT_RE, (m, a, ref, b) => {
        const v = fingerprint(resolve(url, ref), [...stack, url]);
        return v ? `${a}${ref}?v=${v}${b}` : m;
      }));
    }
    f.version = hash(f.body);
    return f.version;
  }
  for (const url of files.keys()) fingerprint(url);
  for (const [url, f] of files) {
    if (url.endsWith('.html')) {
      f.body = Buffer.from(text(f).replace(REF_RE, (m, a, ref, b) => {
        const v = files.get(resolve(url, ref))?.version;
        return v ? `${a}${ref}?v=${v}${b}` : m;
      }));
      f.version = hash(f.body);
    }
    f.type = TYPES[path.extname(url)] ?? 'application/octet-stream';
    f.etag = `"${f.version}"`;
    f.br = zlib.brotliCompressSync(f.body);
    f.gzip = zlib.gzipSync(f.body, { level: 9 });
  }

  return (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    const url = req.path.endsWith('/') ? `${req.path}index.html` : req.path;
    const f = files.get(url);
    if (!f) return next();
    const immutable = req.query.v === f.version;
    res.set({
      'Content-Type': f.type, ETag: f.etag, Vary: 'Accept-Encoding',
      'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
    });
    // сравнение без учёта W/: прокси со сжатием может сделать ETag «слабым»
    if ((req.get('If-None-Match') || '').replace(/^W\//, '') === f.etag) return res.status(304).end();
    const encoding = req.acceptsEncodings('br', 'gzip', 'identity');
    const body = encoding === 'br' ? f.br : encoding === 'gzip' ? f.gzip : f.body;
    if (encoding !== 'identity' && encoding && body.length < f.body.length) res.set('Content-Encoding', encoding);
    const out = res.get('Content-Encoding') ? body : f.body;
    res.set('Content-Length', String(out.length));
    res.end(req.method === 'HEAD' ? undefined : out);
  };
}

module.exports = { staticAssets };
