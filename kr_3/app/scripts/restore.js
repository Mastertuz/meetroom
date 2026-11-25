'use strict';

// Восстановление: node scripts/restore.js <файл-копия> [--db=путь]
// Проверяет целостность копии, сохраняет текущую БД как *.before-restore и подменяет её копией.
// Приложение на время восстановления нужно остановить.
const fs = require('node:fs');
const { checkIntegrity } = require('../src/db/maintenance');

const [src] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const dbFile = (process.argv.find((a) => a.startsWith('--db=')) || '').split('=')[1]
  || process.env.DB_FILE || 'data/meetroom.db';
if (!src) { console.error('Использование: node scripts/restore.js <файл-копия> [--db=путь]'); process.exit(2); }

const check = checkIntegrity(src);
if (!check.ok) { console.error(`Копия не прошла проверку: ${check.problems.join('; ')}`); process.exit(1); }

if (fs.existsSync(dbFile)) fs.copyFileSync(dbFile, `${dbFile}.before-restore`);
for (const ext of ['-wal', '-shm']) fs.rmSync(dbFile + ext, { force: true }); // хвосты журнала старой БД
fs.copyFileSync(src, dbFile);
console.log(`Восстановлено из ${src} в ${dbFile}`);
