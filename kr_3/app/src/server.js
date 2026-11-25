'use strict';

const { loadConfig } = require('./config');
const { openDatabase, seed, schemaVersion } = require('./db');
const { runMaintenance } = require('./db/maintenance');
const { createApp } = require('./app');

const config = loadConfig();
const db = openDatabase(config.dbFile);
const seeded = seed(db, config);
const app = createApp({ db, config });
const { logger, services } = app.locals.ctx;
logger.info('db_ready', { file: config.dbFile, schemaVersion: schemaVersion(db), seeded });

const server = app.listen(config.port, config.host, () => {
  logger.info('started', { port: config.port, node: process.version });
});

// Плановая очистка устаревших данных и запись накопленных событий активности
const maintenanceTimer = setInterval(() => {
  try {
    logger.info('maintenance', runMaintenance(db, config));
  } catch (err) {
    logger.error('maintenance_failed', { error: err.message });
  }
}, config.maintenanceIntervalMs);
const activityTimer = setInterval(() => {
  try {
    services.activity.flush();
  } catch (err) {
    logger.error('activity_flush_failed', { error: err.message });
  }
}, config.activityFlushMs);
maintenanceTimer.unref();
activityTimer.unref();

// Корректное завершение: дожидаемся текущих запросов, дописываем буфер активности и закрываем БД
function shutdown(signal) {
  logger.info('stopping', { signal });
  clearInterval(maintenanceTimer);
  clearInterval(activityTimer);
  server.close(() => {
    services.activity.flush();
    db.close();
    process.exit(0);
  });
  server.closeIdleConnections();
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
process.on('unhandledRejection', (err) => {
  logger.error('unhandled_rejection', { error: err?.message, stack: err?.stack });
  process.exit(1); // состояние процесса неизвестно: безопаснее перезапуск
});
