'use strict';

const crypto = require('node:crypto');
const { optionalInt } = require('./validation');
const { AppError, badRequest } = require('./errors');
const { roomEtag } = require('./security/etag');

/** Параметры страницы ?limit=&offset= с ограничениями. */
function parsePage(query, { defaultLimit = 20, maxLimit = 100 } = {}) {
  return {
    limit: optionalInt(query.limit, 'limit', { min: 1, max: maxLimit }) ?? defaultLimit,
    offset: optionalInt(query.offset, 'offset', { min: 0, max: 1_000_000 }) ?? 0,
  };
}

/** Заголовки X-Total-Count и Link (RFC 8288: rel="next"/"prev") и блок page для тела ответа. */
function pageInfo(req, res, { limit, offset, total }) {
  const link = (off, rel) => {
    const url = new URL(req.originalUrl, 'http://x');
    url.searchParams.set('limit', limit);
    url.searchParams.set('offset', off);
    return `<${url.pathname}${url.search}>; rel="${rel}"`;
  };
  const links = [];
  if (offset + limit < total) links.push(link(offset + limit, 'next'));
  if (offset > 0) links.push(link(Math.max(0, offset - limit), 'prev'));
  res.set('X-Total-Count', String(total));
  if (links.length) res.append('Link', links.join(', ')); // append: не затираем Link: rel="successor-version" устаревшего алиаса
  return { limit, offset, total };
}

/** Разбор ?sort=capacity,-name по белому списку полей → "ORDER BY ..." (имена колонок не из ввода). */
function parseSort(value, allowed, fallback) {
  if (value === undefined || value === '') return fallback;
  const parts = String(value).split(',').map((s) => s.trim()).filter(Boolean);
  if (parts.length === 0 || parts.length > 3) throw badRequest('Некорректный параметр sort');
  return parts.map((p) => {
    const desc = p.startsWith('-');
    const col = allowed[desc ? p.slice(1) : p];
    if (!col) throw badRequest(`Сортировка по «${p}» не поддерживается`, { allowed: Object.keys(allowed) });
    return `${col} ${desc ? 'DESC' : 'ASC'}`;
  }).join(', ');
}

/** Значение cookie по имени (без внешней зависимости cookie-parser). */
function readCookie(req, name) {
  for (const part of (req.headers.cookie || '').split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return undefined;
}

/**
 * Идемпотентность POST по заголовку Idempotency-Key.
 * Ответ 2xx сохраняется; повтор с тем же телом возвращает его без повторного выполнения,
 * повтор с другим телом — 422.
 */
function idempotency(store) {
  return (req, res, next) => {
    const key = req.get('Idempotency-Key');
    if (!key) return next();
    if (!/^[A-Za-z0-9_.:-]{8,100}$/.test(key)) {
      return next(badRequest('Idempotency-Key: 8–100 символов (буквы, цифры, _ . : -)'));
    }
    const hash = crypto.createHash('sha256').update(`${req.method} ${req.baseUrl}${req.path}\n${JSON.stringify(req.body)}`).digest('hex');
    const prev = store.findIdempotent(req.user.id, key);
    if (prev) {
      if (prev.request_hash !== hash) {
        return next(new AppError(422, 'IDEMPOTENCY_KEY_REUSED', 'Этот Idempotency-Key уже использован с другим запросом'));
      }
      res.set('Idempotent-Replay', 'true');
      return res.status(prev.status_code).json(JSON.parse(prev.response));
    }
    const json = res.json.bind(res);
    res.json = (body) => {
      if (res.statusCode >= 200 && res.statusCode < 300) {
        store.saveIdempotent(req.user.id, key, hash, res.statusCode, JSON.stringify(body));
      }
      return json(body);
    };
    next();
  };
}

module.exports = { parsePage, pageInfo, parseSort, roomEtag, readCookie, idempotency };
