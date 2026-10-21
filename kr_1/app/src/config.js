'use strict';

const path = require('node:path');

/** Конфигурация из переменных окружения (12-factor). */
function loadConfig(env = process.env) {
  const isProd = env.NODE_ENV === 'production';
  const jwtSecret = env.JWT_SECRET || (isProd ? '' : 'dev-secret-change-me-dev-secret-change-me');
  if (jwtSecret.length < 32) {
    throw new Error('JWT_SECRET должен быть задан и содержать не менее 32 символов');
  }
  if (isProd && !env.ADMIN_PASSWORD) {
    throw new Error('В production необходимо задать ADMIN_PASSWORD');
  }
  return {
    port: Number(env.PORT) || 3000,
    host: env.HOST || '0.0.0.0',
    dbFile: env.DB_FILE || path.join(__dirname, '..', 'data', 'meetroom.db'),
    jwtSecret,
    jwtTtlSeconds: Number(env.JWT_TTL_SECONDS) || 8 * 3600,
    adminEmail: env.ADMIN_EMAIL || 'admin@meetroom.local',
    adminPassword: env.ADMIN_PASSWORD || 'Admin12345',
    cacheTtlMs: Number(env.CACHE_TTL_MS) || 30_000,
    loginWindowMs: 15 * 60_000,
    loginMaxAttempts: Number(env.LOGIN_MAX_ATTEMPTS) || 10,
    registerMaxPerWindow: Number(env.REGISTER_MAX) || 20,
    apiRateLimitPerMinute: Number(env.API_RATE_LIMIT) || 300,
    trustProxy: env.TRUST_PROXY === '1',
    logRequests: env.LOG_REQUESTS !== '0',
    logErrors: true,
  };
}

module.exports = { loadConfig };
