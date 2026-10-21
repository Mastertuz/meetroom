'use strict';

const jwt = require('./security/jwt');
const { AppError, unauthorized, forbidden } = require('./errors');

/** Заголовки безопасности (аналог helmet): CSP, запрет фреймов, nosniff и т.д. */
function securityHeaders(req, res, next) {
  res.setHeader('Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; " +
    "connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'");
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  next();
}

/** Структурированный лог запросов в формате JSON (одна строка — один запрос). */
function requestLogger(enabled) {
  return (req, res, next) => {
    if (!enabled) return next();
    const started = process.hrtime.bigint();
    res.on('finish', () => {
      const ms = Number(process.hrtime.bigint() - started) / 1e6;
      console.log(JSON.stringify({
        t: new Date().toISOString(), method: req.method, url: req.originalUrl,
        status: res.statusCode, ms: Number(ms.toFixed(2)), user: req.user?.id ?? null,
      }));
    });
    next();
  };
}

/** Извлекает пользователя из Bearer-токена (если есть). */
function authenticate(db, secret) {
  const findUser = db.prepare('SELECT id, email, name, role FROM users WHERE id = ?');
  return (req, res, next) => {
    const header = req.headers.authorization || '';
    if (header.startsWith('Bearer ')) {
      const payload = jwt.verify(header.slice(7), secret);
      // пользователь перечитывается из БД: удалённый/понижённый в правах не пройдёт со старым токеном
      if (payload) req.user = findUser.get(payload.sub) || undefined;
    }
    next();
  };
}

const requireAuth = (req, res, next) => (req.user ? next() : next(unauthorized()));

const requireRole = (role) => (req, res, next) => {
  if (!req.user) return next(unauthorized());
  if (req.user.role !== role) return next(forbidden());
  next();
};

/** Ограничение частоты запросов (fixed window) — защита от перебора паролей и спама. */
function rateLimit({ windowMs, max, keyFn = (req) => req.ip }) {
  const hits = new Map();
  const timer = setInterval(() => {
    const now = Date.now();
    for (const [k, v] of hits) if (v.reset <= now) hits.delete(k);
  }, windowMs);
  timer.unref();

  return (req, res, next) => {
    const key = keyFn(req);
    const now = Date.now();
    let entry = hits.get(key);
    if (!entry || entry.reset <= now) {
      entry = { count: 0, reset: now + windowMs };
      hits.set(key, entry);
    }
    entry.count++;
    res.setHeader('RateLimit-Limit', max);
    res.setHeader('RateLimit-Remaining', Math.max(0, max - entry.count));
    if (entry.count > max) {
      res.setHeader('Retry-After', Math.ceil((entry.reset - now) / 1000));
      return next(new AppError(429, 'TOO_MANY_REQUESTS', 'Слишком много запросов, попробуйте позже'));
    }
    next();
  };
}

/** Единый обработчик ошибок: наружу не уходят стек-трейсы и тексты SQL. */
function errorHandler(logErrors) {
  // eslint-disable-next-line no-unused-vars
  return (err, req, res, next) => {
    let e = err;
    if (!(e instanceof AppError)) {
      const msg = String(err?.message || '');
      if (msg.includes('BOOKING_OVERLAP')) {
        e = new AppError(409, 'BOOKING_OVERLAP', 'Комната уже занята в это время');
      } else if (msg.includes('UNIQUE constraint failed')) {
        e = new AppError(409, 'ALREADY_EXISTS', 'Запись с такими данными уже существует');
      } else if (err?.type === 'entity.parse.failed') {
        e = new AppError(400, 'INVALID_JSON', 'Некорректный JSON в теле запроса');
      } else if (err?.type === 'entity.too.large') {
        e = new AppError(413, 'PAYLOAD_TOO_LARGE', 'Слишком большое тело запроса');
      } else {
        if (logErrors) console.error(err);
        e = new AppError(500, 'INTERNAL_ERROR', 'Внутренняя ошибка сервера');
      }
    }
    res.status(e.status).json({ error: { code: e.code, message: e.message, ...(e.details && { details: e.details }) } });
  };
}

module.exports = { securityHeaders, requestLogger, authenticate, requireAuth, requireRole, rateLimit, errorHandler };
