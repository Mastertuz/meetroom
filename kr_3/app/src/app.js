'use strict';

const path = require('node:path');
const express = require('express');
const { TTLCache } = require('./cache');
const { Metrics } = require('./metrics');
const { EventBus } = require('./events');
const { createLogger } = require('./logger');
const { createStatementCache } = require('./db/statements');
const { newestBackupAgeSeconds } = require('./db/maintenance');
const { schemaVersion } = require('./db');
const { createRepositories } = require('./repositories');
const { createServices } = require('./services');
const { createApiRouter } = require('./routes');
const { registerSubscribers } = require('./subscribers');
const { staticAssets } = require('./static');
const { can } = require('./security/permissions');
const { unauthorized, forbidden } = require('./errors');
const {
  securityHeaders, requestId, requestLogger, cors, negotiate, deprecatedAlias, identifyClient,
  authenticate, rateLimit, errorHandler,
} = require('./middleware');

const ROOT = path.join(__dirname, '..');

/**
 * Composition root: единственное место, где создаются и связываются части приложения
 * (репозитории → сервисы → маршруты, подписчики событий). Зависимости передаются явно,
 * поэтому в тестах подставляются БД в памяти и «замороженное» время.
 */
function createContext({ db, config, clock }) {
  const logger = createLogger({ level: config.logRequests || config.logErrors ? config.logLevel : 'silent', base: { version: config.version } });
  const metrics = new Metrics({ version: config.version });
  const prep = createStatementCache(db, 256, (sql, seconds) => {
    metrics.observeQuery(sql, seconds);
    if (seconds * 1000 >= config.slowQueryMs) {
      metrics.slowQueries++;
      logger.warn('slow_query', { ms: Number((seconds * 1000).toFixed(1)), sql: sql.replace(/\s+/g, ' ').slice(0, 300) });
    }
  });
  const cache = new TTLCache({ ttlMs: config.cacheTtlMs });
  const events = new EventBus((err, type) => logger.error('subscriber_failed', { event: type, error: err.message }));
  const repos = createRepositories({ db, prep });
  const services = createServices({ repos, config, clock, events, cache });
  registerSubscribers({ events, cache, repos, metrics, activity: services.activity });
  return { db, prep, config, cache, clock, metrics, events, logger, repos, services, startedAt: Date.now() };
}

function metricsHandler(ctx) {
  const { config, metrics, repos, cache, services, clock, db } = ctx;
  const counter = (help, value) => ({ help, value, type: 'counter' });
  return (req, res, next) => {
    const bearer = (req.get('Authorization') || '').replace(/^Bearer /, '');
    const allowed = (Boolean(config.metricsToken) && bearer === config.metricsToken) || can(services.auth.principal(bearer)?.user, 'metrics:read');
    if (!allowed) return next(bearer ? forbidden() : unauthorized());
    const backupAge = config.backupDir ? newestBackupAgeSeconds(config.backupDir) : null;
    res.type('text/plain; version=0.0.4').send(metrics.render({
      // -1 — копий нет (или каталог недоступен): алерт сработает так же, как при устаревшей копии
      ...(config.backupDir && { meetroom_backup_age_seconds: { help: 'Возраст последней резервной копии, с (-1 — нет копий)', value: backupAge ?? -1 } }),
      meetroom_users: { help: 'Пользователей', value: repos.users.count() },
      meetroom_rooms_active: { help: 'Активных комнат', value: repos.rooms.countActive() },
      meetroom_bookings_active: { help: 'Активных броней', value: repos.admin.activeBookings() },
      meetroom_sessions_active: { help: 'Действующих сессий', value: repos.sessions.countActive(Math.floor(clock().getTime() / 1000)) },
      meetroom_cache_hits_total: counter('Попаданий в кэш', cache.stats.hits),
      meetroom_cache_misses_total: counter('Промахов кэша', cache.stats.misses),
      meetroom_schema_version: { help: 'Версия схемы БД', value: schemaVersion(db) },
    }));
  };
}

/**
 * Версионирование: актуальный API — /api/v1. Старые адреса /api/* работают как алиас
 * с заголовками Deprecation/Link (политика совместимости описана в отчёте ПР11–12).
 */
function createApp({ db, config, clock = () => new Date() }) {
  const ctx = createContext({ db, config, clock });
  const app = express();

  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', 1); // за nginx — корректный req.ip

  app.use(requestId);
  app.use(securityHeaders);
  app.use(cors(config.corsOrigins));
  app.use(requestLogger(config.logRequests ? ctx.logger : null, ctx.metrics));
  app.use(express.json({ limit: '10kb' })); // ограничение размера тела — защита от DoS

  // ---- Служебные эндпоинты (вне лимитов и версионирования) ----
  // liveness: процесс жив и отвечает
  app.get('/api/health', (req, res) => {
    res.json({ status: 'ok', version: config.version, uptimeSeconds: Math.round((Date.now() - ctx.startedAt) / 1000) });
  });
  // readiness: БД доступна и схема нужной версии — по этому признаку балансировщик пускает трафик
  app.get('/api/ready', (req, res) => {
    try {
      ctx.repos.admin.ping();
      res.json({ status: 'ready', schemaVersion: schemaVersion(db) });
    } catch {
      res.status(503).json({ status: 'unavailable' });
    }
  });
  app.get('/api/openapi.yaml', (req, res) => res.sendFile(path.join(ROOT, 'docs', 'openapi.yaml')));
  // Метрики Prometheus: токен сборщика или JWT администратора. Снаружи путь дополнительно закрыт в nginx.
  app.get('/metrics', metricsHandler(ctx));

  // ---- REST API ----
  const api = express.Router();
  api.use(rateLimit({ windowMs: 60_000, max: config.apiRateLimitPerMinute }));
  api.use(negotiate);
  api.use(identifyClient);
  api.use(authenticate(ctx.services.auth));
  api.use(createApiRouter(ctx));
  app.use('/api/v1', api);
  app.use('/api', deprecatedAlias, api);

  app.use(staticAssets(path.join(ROOT, 'public')));
  app.use(errorHandler(config.logErrors ? ctx.logger : null));
  app.locals.ctx = ctx;
  return app;
}

module.exports = { createApp };
