'use strict';

// Плановая очистка БД: node scripts/maintenance.js
const { loadConfig } = require('../src/config');
const { openDatabase } = require('../src/db');
const { runMaintenance } = require('../src/db/maintenance');

const config = loadConfig();
const db = openDatabase(config.dbFile);
console.log(JSON.stringify({ t: new Date().toISOString(), maintenance: runMaintenance(db, config) }));
db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
db.close();
