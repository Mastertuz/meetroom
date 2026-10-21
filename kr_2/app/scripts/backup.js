'use strict';

// Резервное копирование: node scripts/backup.js [каталог] [--keep=N] [--every=секунды]
// Без --every делает одну копию и завершается; с --every работает как сервис (контейнер backup).
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { backupTo, checkIntegrity, pruneBackups } = require('../src/db/maintenance');

const args = process.argv.slice(2);
const opt = (name, def) => (args.find((a) => a.startsWith(`--${name}=`)) || '').split('=')[1] ?? def;
const dir = args.find((a) => !a.startsWith('--')) || process.env.BACKUP_DIR || path.join(__dirname, '..', 'backups');
const dbFile = process.env.DB_FILE || path.join(__dirname, '..', 'data', 'meetroom.db');
const keep = Number(opt('keep', process.env.BACKUP_KEEP || 14));
const every = Number(opt('every', 0));

function once() {
  const db = new DatabaseSync(dbFile, { readOnly: true });
  try {
    const file = backupTo(db, dir);
    const check = checkIntegrity(file);
    if (!check.ok) throw new Error(`Копия повреждена: ${check.problems.join('; ')}`);
    const removed = pruneBackups(dir, keep);
    console.log(JSON.stringify({ t: new Date().toISOString(), backup: file, verified: true, pruned: removed.length }));
  } finally {
    db.close();
  }
}

once();
if (every > 0) {
  setInterval(() => { try { once(); } catch (e) { console.error(JSON.stringify({ t: new Date().toISOString(), backupError: e.message })); } }, every * 1000);
  process.on('SIGTERM', () => process.exit(0));
}
