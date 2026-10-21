'use strict';

// «Функции пригодности» архитектуры: правила зависимостей между слоями проверяются автоматически,
// чтобы монолит оставался модульным и его можно было разделять дальше (отчёт ПР15).
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SRC = path.join(__dirname, '..', '..', 'src');
const files = (dir) => fs.readdirSync(path.join(SRC, dir)).filter((f) => f.endsWith('.js')).map((f) => path.join(dir, f));
const requires = (file) => [...fs.readFileSync(path.join(SRC, file), 'utf8').matchAll(/require\(\s*'([^']+)'\s*\)/g)].map((m) => m[1]);
const allFiles = ['.', 'routes', 'services', 'db', 'security'].flatMap((d) => (d === '.' ? fs.readdirSync(SRC).filter((f) => f.endsWith('.js')) : files(d)));

describe('Архитектурные правила', () => {
  it('драйвер БД (node:sqlite) подключается только в слое src/db — замена СУБД затрагивает один каталог', () => {
    const offenders = allFiles.filter((f) => !f.startsWith(`db${path.sep}`) && requires(f).includes('node:sqlite'));
    assert.deepEqual(offenders, []);
  });

  it('маршруты не зависят друг от друга: модули изолированы и могут быть вынесены отдельно', () => {
    const routeNames = files('routes').map((f) => path.basename(f, '.js'));
    for (const f of files('routes')) {
      const bad = requires(f).filter((r) => r.startsWith('./') && routeNames.includes(path.basename(r)));
      assert.deepEqual(bad, [], `${f} зависит от другого маршрута`);
    }
  });

  it('бизнес-правила (services) не знают о HTTP: нет express, маршрутов и промежуточных слоёв', () => {
    for (const f of files('services')) {
      const bad = requires(f).filter((r) => r === 'express' || /routes|middleware|app$/.test(r));
      assert.deepEqual(bad, [], `${f} зависит от HTTP-слоя`);
    }
  });

  it('слой данных (db) не зависит от верхних слоёв', () => {
    for (const f of files('db')) {
      const bad = requires(f).filter((r) => r === 'express' || /routes|services|middleware|app$/.test(r));
      assert.deepEqual(bad, [], `${f} зависит от верхнего слоя`);
    }
  });

  it('модуль безопасности (security) самодостаточен: зависит только от встроенных модулей', () => {
    for (const f of files('security')) {
      const bad = requires(f).filter((r) => !r.startsWith('node:'));
      assert.deepEqual(bad, [], `${f} тянет внешние зависимости`);
    }
  });

  it('в рантайме единственная внешняя зависимость — express', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(SRC, '..', 'package.json'), 'utf8'));
    assert.deepEqual(Object.keys(pkg.dependencies), ['express']);
  });
});
