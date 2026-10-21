'use strict';

const path = require('node:path');
const express = require('express');
const { TTLCache } = require('./cache');
const { notFound } = require('./errors');
const {
  securityHeaders, requestLogger, authenticate, rateLimit, errorHandler,
} = require('./middleware');

/**
 * Собирает Express-приложение. Зависимости передаются явно (db, config, clock),
 * поэтому в тестах можно подставить БД в памяти и «замороженное» время.
 */
function createApp({ db, config, clock = () => new Date() }) {
  const app = express();
  const cache = new TTLCache({ ttlMs: config.cacheTtlMs });
  const auditStmt = db.prepare('INSERT INTO audit_log (user_id, action, entity, entity_id, ip) VALUES (?, ?, ?, ?, ?)');
  const audit = (userId, action, entity, entityId, ip) => auditStmt.run(userId, action, entity, entityId, ip ?? null);
  const ctx = { db, config, cache, audit, clock, startedAt: Date.now() };

  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', 1); // за nginx — корректный req.ip

  app.use(securityHeaders);
  app.use(requestLogger(config.logRequests));
  app.use(express.json({ limit: '10kb' })); // ограничение размера тела — защита от DoS

  app.get('/api/health', (req, res) => {
    db.prepare('SELECT 1').get();
    res.json({ status: 'ok', uptimeSeconds: Math.round((Date.now() - ctx.startedAt) / 1000) });
  });
  app.get('/api/openapi.yaml', (req, res) => res.sendFile(path.join(__dirname, '..', 'docs', 'openapi.yaml')));

  app.use('/api', rateLimit({ windowMs: 60_000, max: config.apiRateLimitPerMinute }));
  app.use('/api', authenticate(db, config.jwtSecret));
  app.use('/api/auth', require('./routes/auth')(ctx));
  app.use('/api/rooms', require('./routes/rooms')(ctx));
  app.use('/api/bookings', require('./routes/bookings')(ctx));
  app.use('/api/admin', require('./routes/admin')(ctx));
  app.use('/api', (req, res, next) => next(notFound('Маршрут не найден')));

  // Статика фронтенда: долгий кэш для ассетов, index.html — всегда свежий
  app.use(express.static(path.join(__dirname, '..', 'public'), {
    etag: true,
    setHeaders(res, filePath) {
      res.setHeader('Cache-Control', filePath.endsWith('.html') ? 'no-cache' : 'public, max-age=3600');
    },
  }));

  app.use(errorHandler(config.logErrors));
  app.locals.ctx = ctx;
  return app;
}

module.exports = { createApp };
