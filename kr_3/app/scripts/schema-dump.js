'use strict';

// Итоговая схема (после всех миграций) одним файлом: docs/sql/schema.sql. С ключом --check — проверка, что файл актуален.
const fs = require('node:fs');
const path = require('node:path');
const { openDatabase, schemaVersion } = require('../src/db');

const db = openDatabase(':memory:');
const rows = db.prepare(`SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY
  CASE type WHEN 'table' THEN 1 WHEN 'index' THEN 2 WHEN 'view' THEN 3 ELSE 4 END, name`).all();
const count = (t) => rows.filter((r) => r.type === t).length;
const text = `-- Создано автоматически: npm run schema:dump. Не редактировать.
-- Версия схемы ${schemaVersion(db)}: таблиц ${count('table')}, индексов ${count('index')}, представлений ${count('view')}, триггеров ${count('trigger')}.

${rows.map((r) => `${r.sql};`).join('\n\n')}
`;
const file = path.join(__dirname, '..', 'docs', 'sql', 'schema.sql');
if (process.argv.includes('--check')) {
  if (fs.readFileSync(file, 'utf8') !== text) {
    console.error('docs/sql/schema.sql устарел: выполните npm run schema:dump');
    process.exit(1);
  }
  console.log('schema.sql актуален');
} else {
  fs.writeFileSync(file, text);
  console.log(text.split('\n')[1]);
}
