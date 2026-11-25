'use strict';

const crypto = require('node:crypto');
const { can } = require('./security/permissions');
const { describeDevice } = require('./security/device');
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
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  next();
}

/** Сквозной идентификатор запроса: берётся из X-Request-Id (если корректен) или генерируется. */
function requestId(req, res, next) {
  const incoming = req.get('X-Request-Id');
  req.id = incoming && /^[\w.-]{8,64}$/.test(incoming) ? incoming : crypto.randomUUID();
  res.setHeader('X-Request-Id', req.id);
  next();
}

/**
 * Название маршрута для метрик: шаблон (/api/v1/rooms/:id), а не конкретный URL — иначе кардинальность взрывается.
 * Префикс берётся из res.locals.mount, а не из req.baseUrl: при ошибке Express восстанавливает baseUrl в '',
 * и ответы 4xx/5xx попадали бы в ряды вида «/login» или «» (дефект Д-01, ПР25).
 */
function routeLabel(req, res) {
  const { mount } = res.locals;
  if (mount) return `${mount}${req.route ? req.route.path.replace(/^\/$/, '') : '/*'}`;
  if (req.route) return req.route.path;
  return req.path.startsWith('/api') ? 'unmatched_api' : 'static';
}

/** Структурированный журнал запросов (JSON, одна строка на запрос) и сбор метрик. */
function requestLogger(logger, metrics) {
  return (req, res, next) => {
    const started = process.hrtime.bigint();
    metrics?.requestStarted();
    res.on('close', () => metrics?.requestFinished());
    res.on('finish', () => {
      const ms = Number(process.hrtime.bigint() - started) / 1e6;
      if (metrics && req.path !== '/metrics') metrics.observe(req.method, routeLabel(req, res), res.statusCode, ms / 1000);
      if (!logger || req.path === '/metrics') return;
      const level = res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info';
      logger[level]('http', {
        // строка запроса (?q=…) в журнал не пишется: в ней могут быть введённые пользователем данные
        id: req.id, method: req.method, route: routeLabel(req, res), path: req.originalUrl.split('?')[0],
        status: res.statusCode, ms: Number(ms.toFixed(2)), user: req.user?.id ?? null,
      });
    });
    next();
  };
}

/** CORS: разрешённые источники задаются в конфигурации; по умолчанию кросс-доменные запросы запрещены. */
function cors(allowedOrigins) {
  return (req, res, next) => {
    const origin = req.get('Origin');
    if (origin && allowedOrigins.includes(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Expose-Headers', 'X-Total-Count, Link, ETag, X-Request-Id, Idempotent-Replay, RateLimit-Remaining');
      if (req.method === 'OPTIONS') {
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE');
        res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, If-Match, Idempotency-Key, X-Request-Id');
        res.setHeader('Access-Control-Max-Age', '600');
        return res.status(204).end();
      }
    }
    next();
  };
}

/** Согласование содержимого: API работает только с JSON (415 / 406 вместо молчаливого игнорирования). */
function negotiate(req, res, next) {
  if (['POST', 'PUT', 'PATCH'].includes(req.method)) {
    const hasBody = Number(req.headers['content-length'] || 0) > 0 || req.headers['transfer-encoding'];
    if (hasBody && !req.is('application/json')) {
      return next(new AppError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Поддерживается только Content-Type: application/json'));
    }
  }
  if (req.headers.accept && !req.accepts('json')) {
    return next(new AppError(406, 'NOT_ACCEPTABLE', 'API отдаёт только application/json'));
  }
  next();
}

/** Для старых адресов /api/* (без версии): подсказка клиентам, что пора переходить на /api/v1. */
function deprecatedAlias(req, res, next) {
  res.setHeader('Deprecation', 'true');
  res.setHeader('Link', `</api/v1${req.path}>; rel="successor-version"`);
  next();
}

/** Описание клиента (устройство, адрес, отказ от сбора статистики) — без хранения User-Agent. */
function identifyClient(req, res, next) {
  const { device, browser } = describeDevice(req.get('User-Agent'));
  req.client = { ip: req.ip, device, browser, doNotTrack: req.get('DNT') === '1' || req.get('Sec-GPC') === '1' };
  req.actor = req.client;
  next();
}

/** Извлекает пользователя из Bearer-токена (если есть). Отозванная сессия и заблокированный пользователь не проходят. */
function authenticate(auth) {
  return (req, res, next) => {
    const header = req.headers.authorization || '';
    const found = header.startsWith('Bearer ') ? auth.principal(header.slice(7)) : undefined;
    if (found) {
      req.user = found.user;
      req.actor = { ...req.client, ...found };
    }
    next();
  };
}

const requireAuth = (req, res, next) => (req.user ? next() : next(unauthorized()));

/** Доступ по разрешению (RBAC): 401 без входа, 403 без нужного права. */
const requirePermission = (permission) => (req, res, next) => {
  if (!req.user) return next(unauthorized());
  if (!can(req.user, permission)) return next(forbidden());
  next();
};

/** Запросы, которые опираются на cookie, принимаются только со своего сайта (вторая линия защиты от CSRF). */
function sameOrigin(req, res, next) {
  const origin = req.get('Origin');
  if (origin && origin !== 'null') {
    let host;
    try { host = new URL(origin).host; } catch { host = ''; }
    if (host !== req.get('Host')) return next(forbidden('Запрос с другого сайта отклонён'));
  } else if (origin === 'null' || req.get('Sec-Fetch-Site') === 'cross-site') {
    return next(forbidden('Запрос с другого сайта отклонён'));
  }
  next();
}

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

/** Известные технические ошибки → понятный ответ. Новая строка таблицы вместо новой ветки if (принцип открытости/закрытости). */
const KNOWN_ERRORS = [
  [(err, msg) => msg.includes('BOOKING_OVERLAP'), 409, 'BOOKING_OVERLAP', 'Комната уже занята в это время'],
  [(err, msg) => msg.includes('FOREIGN KEY constraint failed'), 409, 'REFERENCE_CONFLICT', 'Операция нарушает связи данных (запись используется или не существует)'],
  [(err, msg) => msg.includes('UNIQUE constraint failed'), 409, 'ALREADY_EXISTS', 'Запись с такими данными уже существует'],
  [(err) => err?.type === 'entity.parse.failed', 400, 'INVALID_JSON', 'Некорректный JSON в теле запроса'],
  [(err) => err?.type === 'entity.too.large', 413, 'PAYLOAD_TOO_LARGE', 'Слишком большое тело запроса'],
];

function toAppError(err, req, logger) {
  if (err instanceof AppError) return err;
  const msg = String(err?.message || '');
  const known = KNOWN_ERRORS.find(([matches]) => matches(err, msg));
  if (known) return new AppError(...known.slice(1));
  logger?.error('unhandled', { id: req.id, error: msg, stack: err?.stack });
  return new AppError(500, 'INTERNAL_ERROR', 'Внутренняя ошибка сервера');
}

/** Единый обработчик ошибок: наружу не уходят стек-трейсы и тексты SQL. */
function errorHandler(logger) {
  // четвёртый параметр обязателен: по числу параметров Express отличает обработчик ошибок
  return (err, req, res, _next) => {
    const e = toAppError(err, req, logger);
    if (e.details?.retryAfterSeconds) res.setHeader('Retry-After', e.details.retryAfterSeconds);
    res.status(e.status).json({
      error: { code: e.code, message: e.message, ...(e.details && { details: e.details }), requestId: req.id },
    });
  };
}

module.exports = {
  securityHeaders, requestId, requestLogger, cors, negotiate, deprecatedAlias, identifyClient,
  authenticate, requireAuth, requirePermission, sameOrigin, rateLimit, errorHandler,
};
