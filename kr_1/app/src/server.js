'use strict';

const { loadConfig } = require('./config');
const { openDatabase, seed } = require('./db');
const { createApp } = require('./app');

const config = loadConfig();
const db = openDatabase(config.dbFile);
if (seed(db, config)) {
  console.log(`БД инициализирована, администратор: ${config.adminEmail}`);
}

const server = createApp({ db, config }).listen(config.port, config.host, () => {
  console.log(`MeetRoom запущен: http://localhost:${config.port}`);
});

// Корректное завершение: дожидаемся текущих запросов и закрываем БД
function shutdown(signal) {
  console.log(`Получен ${signal}, завершаем работу...`);
  server.close(() => {
    db.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
