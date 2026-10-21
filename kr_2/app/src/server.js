'use strict';

const { loadConfig } = require('./config');
const { openDatabase, seed, schemaVersion } = require('./db');
const { runMaintenance } = require('./db/maintenance');
const { createApp } = require('./app');

const config = loadConfig();
const db = openDatabase(config.dbFile);
console.log(`БД: ${config.dbFile}, версия схемы ${schemaVersion(db)}`);
if (seed(db, config)) {
  console.log(`БД инициализирована, администратор: ${config.adminEmail}`);
}

const server = createApp({ db, config }).listen(config.port, config.host, () => {
  console.log(`MeetRoom запущен: http://localhost:${config.port}`);
});

// Плановая очистка устаревших данных (ключи идемпотентности, аудит, прочитанные уведомления)
const maintenanceTimer = setInterval(() => {
  try {
    console.log(JSON.stringify({ t: new Date().toISOString(), maintenance: runMaintenance(db, config) }));
  } catch (err) {
    console.error('Ошибка плановой очистки:', err.message);
  }
}, config.maintenanceIntervalMs);
maintenanceTimer.unref();

// Корректное завершение: дожидаемся текущих запросов и закрываем БД
function shutdown(signal) {
  console.log(`Получен ${signal}, завершаем работу...`);
  clearInterval(maintenanceTimer);
  server.close(() => {
    db.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
