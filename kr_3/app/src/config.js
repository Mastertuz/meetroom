'use strict';

const path = require('node:path');

const number = (value, fallback) => Number(value) || fallback;
const list = (value) => (value || '').split(',').map((s) => s.trim()).filter(Boolean);

/** Проверка обязательных значений: приложение с небезопасной настройкой не запускается вовсе. */
function assertSecure(jwtSecret, isProd, env) {
  if (jwtSecret.length < 32) {
    throw new Error('JWT_SECRET должен быть задан и содержать не менее 32 символов');
  }
  if (isProd && !env.ADMIN_PASSWORD) {
    throw new Error('В production необходимо задать ADMIN_PASSWORD');
  }
}

/** Конфигурация из переменных окружения (12-factor). */
function loadConfig(env = process.env) {
  const isProd = env.NODE_ENV === 'production';
  const jwtSecret = env.JWT_SECRET || (isProd ? '' : 'dev-secret-change-me-dev-secret-change-me');
  assertSecure(jwtSecret, isProd, env);
  return {
    version: env.APP_VERSION || 'dev',
    port: number(env.PORT, 3000),
    host: env.HOST || '0.0.0.0',
    dbFile: env.DB_FILE || path.join(__dirname, '..', 'data', 'meetroom.db'),
    jwtSecret,
    jwtTtlSeconds: number(env.JWT_TTL_SECONDS, 15 * 60), // access-токен короткий: украденный быстро перестаёт действовать
    sessionTtlSeconds: number(env.SESSION_TTL_SECONDS, 14 * 24 * 3600), // срок сессии (refresh-токен)
    cookieSecure: env.COOKIE_SECURE ? env.COOKIE_SECURE === '1' : isProd,
    // блокировка входа после серии неудач (дополнительно к лимиту по IP)
    lockThreshold: number(env.LOCK_THRESHOLD, 8),
    lockSeconds: number(env.LOCK_SECONDS, 15 * 60),
    refreshMaxPerMinute: number(env.REFRESH_MAX, 30),
    feedbackMaxPerHour: number(env.FEEDBACK_MAX, 10),
    // сбор активности (ПР29–30)
    activityEnabled: env.ACTIVITY !== '0',
    activityBufferMax: 5000,
    activityFlushMs: number(env.ACTIVITY_FLUSH_MS, 2000),
    activityRetentionDays: number(env.ACTIVITY_RETENTION_DAYS, 90),
    adminEmail: env.ADMIN_EMAIL || 'admin@meetroom.local',
    adminPassword: env.ADMIN_PASSWORD || 'Admin12345',
    cacheTtlMs: number(env.CACHE_TTL_MS, 30_000),
    loginWindowMs: 15 * 60_000,
    loginMaxAttempts: number(env.LOGIN_MAX_ATTEMPTS, 10),
    registerMaxPerWindow: number(env.REGISTER_MAX, 20),
    apiRateLimitPerMinute: number(env.API_RATE_LIMIT, 300),
    trustProxy: env.TRUST_PROXY === '1',
    logRequests: env.LOG_REQUESTS !== '0',
    logErrors: true,
    logLevel: env.LOG_LEVEL || 'info',
    slowQueryMs: number(env.SLOW_QUERY_MS, 100), // запросы БД дольше порога попадают в журнал
    // CORS: список разрешённых источников через запятую; пусто — только тот же источник
    corsOrigins: list(env.CORS_ORIGINS),
    // токен для сбора метрик Prometheus (GET /metrics); без токена доступ только у администратора
    metricsToken: env.METRICS_TOKEN || '',
    // сроки хранения данных (ПР9), дней
    auditRetentionDays: number(env.AUDIT_RETENTION_DAYS, 180),
    notificationRetentionDays: number(env.NOTIFICATION_RETENTION_DAYS, 30),
    // каталог с копиями БД (только чтение) — по нему считается метрика «возраст последней копии»
    backupDir: env.BACKUP_DIR || '',
    maintenanceIntervalMs: number(env.MAINTENANCE_INTERVAL_MS, 60 * 60_000),
  };
}

module.exports = { loadConfig };
