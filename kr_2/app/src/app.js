'use strict';

const path = require('node:path');
const express = require('express');
const { TTLCache } = require('./cache');
const { Metrics } = require('./metrics');
const { schemaVersion } = require('./db');
const { createStatementCache } = require('./db/statements');
const { newestBackupAgeSeconds } = require('./db/maintenance');
const { notFound, unauthorized, forbidden } = require('./errors');
const jwt = require('./security/jwt');
const {
  securityHeaders, requestId, requestLogger, cors, negotiate, deprecatedAlias,
  authenticate, rateLimit, errorHandler,
} = require('./middleware');

/**
 * Собирает Express-приложение. Зависимости передаются явно (db, config, clock),
 * поэтому в тестах можно подставить БД в памяти и «замороженное» время.
 *
 * Версионирование: актуальный API — /api/v1. Старые адреса /api/* работают как алиас
 * с заголовками Deprecation/Link (политика совместимости описана в отчёте ПР11–12).
 */
function createApp({ db, config, clock = () => new Date() }) {
  const app = express();
  const cache = new TTLCache({ ttlMs: config.cacheTtlMs });
  const metrics = new Metrics();
  const auditStmt = db.prepare('INSERT INTO audit_log (user_id, action, entity, entity_id, ip) VALUES (?, ?, ?, ?, ?)');
  const audit = (userId, action, entity, entityId, ip) => auditStmt.run(userId, action, entity, entityId, ip ?? null);
  const prep = createStatementCache(db);
  const ctx = { db, prep, config, cache, audit, clock, metrics, startedAt: Date.now() };

  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', 1); // за nginx — корректный req.ip

  app.use(requestId);
  app.use(securityHeaders);
  app.use(cors(config.corsOrigins));
  app.use(requestLogger(config.logRequests, metrics));
  app.use(express.json({ limit: '10kb' })); // ограничение размера тела — защита от DoS

  // ---- Служебные эндпоинты (вне лимитов и версионирования) ----
  // liveness: процесс жив и отвечает
  app.get('/api/health', (req, res) => {
    res.json({ status: 'ok', uptimeSeconds: Math.round((Date.now() - ctx.startedAt) / 1000) });
  });
  // readiness: БД доступна и схема нужной версии — по этому признаку балансировщик пускает трафик
  app.get('/api/ready', (req, res) => {
    try {
      prep('SELECT 1').get();
      res.json({ status: 'ready', schemaVersion: schemaVersion(db) });
    } catch (err) {
      res.status(503).json({ status: 'unavailable' });
    }
  });
  app.get('/api/openapi.yaml', (req, res) => res.sendFile(path.join(__dirname, '..', 'docs', 'openapi.yaml')));

  // Метрики Prometheus: токен сборщика или JWT администратора. Снаружи путь дополнительно закрыт в nginx.
  app.get('/metrics', (req, res, next) => {
    const bearer = (req.get('Authorization') || '').replace(/^Bearer /, '');
    let allowed = Boolean(config.metricsToken) && bearer === config.metricsToken;
    if (!allowed && bearer) {
      const payload = jwt.verify(bearer, config.jwtSecret);
      allowed = Boolean(payload) && prep('SELECT role FROM users WHERE id = ?').get(payload.sub)?.role === 'admin';
    }
    if (!allowed) return next(bearer ? forbidden() : unauthorized());
    const one = (sql) => prep(sql).get().n;
    const backupAge = config.backupDir ? newestBackupAgeSeconds(config.backupDir) : null;
    res.type('text/plain; version=0.0.4').send(metrics.render({
      // -1 — копий нет (или каталог недоступен): алерт сработает так же, как при устаревшей копии
      ...(config.backupDir && { meetroom_backup_age_seconds: { help: 'Возраст последней резервной копии, с (-1 — нет копий)', value: backupAge ?? -1 } }),
      meetroom_users: { help: 'Пользователей', value: one('SELECT COUNT(*) AS n FROM users') },
      meetroom_rooms_active: { help: 'Активных комнат', value: one('SELECT COUNT(*) AS n FROM rooms WHERE is_active = 1') },
      meetroom_bookings_active: { help: 'Активных броней', value: one('SELECT COALESCE(SUM(bookings_count), 0) AS n FROM room_load') }, // предагрегат (миграция 007), без обхода таблицы броней
      meetroom_cache_hits_total: { help: 'Попаданий в кэш', value: cache.stats.hits },
      meetroom_cache_misses_total: { help: 'Промахов кэша', value: cache.stats.misses },
      meetroom_schema_version: { help: 'Версия схемы БД', value: schemaVersion(db) },
    }));
  });

  // ---- REST API ----
  const api = express.Router();
  api.use(rateLimit({ windowMs: 60_000, max: config.apiRateLimitPerMinute }));
  api.use(negotiate);
  api.use(authenticate(db, config.jwtSecret));
  api.use('/auth', require('./routes/auth')(ctx));
  api.use('/rooms', require('./routes/rooms')(ctx));
  api.use('/equipment', require('./routes/equipment')(ctx));
  api.use('/bookings', require('./routes/bookings')(ctx));
  api.use('/users', require('./routes/users')(ctx));
  api.use('/notifications', require('./routes/notifications')(ctx));
  api.use('/admin', require('./routes/admin')(ctx));
  api.use((req, res, next) => next(notFound('Маршрут не найден')));

  app.use('/api/v1', api);
  app.use('/api', deprecatedAlias, api);

  // Статика фронтенда: HTML/JS/CSS всегда перепроверяются по ETag (дёшево: 304 без тела),
  // остальные ассеты (иконки) кэшируются на час
  app.use(express.static(path.join(__dirname, '..', 'public'), {
    etag: true,
    setHeaders(res, filePath) {
      res.setHeader('Cache-Control', /\.(html|js|css)$/.test(filePath) ? 'no-cache' : 'public, max-age=3600');
    },
  }));

  app.use(errorHandler(config.logErrors));
  app.locals.ctx = ctx;
  return app;
}

module.exports = { createApp };
