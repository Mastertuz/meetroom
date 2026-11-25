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
const allFiles = ['.', 'routes', 'services', 'repositories', 'db', 'security'].flatMap((d) => (d === '.' ? fs.readdirSync(SRC).filter((f) => f.endsWith('.js')) : files(d)));

describe('Архитектурные правила', () => {
  it('драйвер БД (node:sqlite) подключается только в слое src/db — замена СУБД затрагивает один каталог', () => {
    const offenders = allFiles.filter((f) => !f.startsWith(`db${path.sep}`) && requires(f).includes('node:sqlite'));
    assert.deepEqual(offenders, []);
  });

  it('маршруты не зависят друг от друга: модули изолированы и могут быть вынесены отдельно', () => {
    const routeNames = files('routes').map((f) => path.basename(f, '.js'));
    for (const f of files('routes').filter((x) => !x.endsWith('index.js'))) { // index.js — только сборка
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

  it('SQL есть только в репозиториях и слое db: маршруты и сервисы работают через методы репозиториев', () => {
    const SQL = /\b(SELECT\s[\s\S]+?\sFROM|INSERT\s+(OR\s+\w+\s+)?INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM)\b/;
    const offenders = allFiles.filter((f) => !/^(db|repositories)[\\/]/.test(f) && SQL.test(fs.readFileSync(path.join(SRC, f), 'utf8')));
    assert.deepEqual(offenders, []);
  });

  it('репозитории не знают о бизнес-правилах и HTTP', () => {
    for (const f of files('repositories')) {
      const bad = requires(f).filter((r) => r === 'express' || /routes|services|middleware|errors|app$/.test(r));
      assert.deepEqual(bad, [], `${f} зависит от верхнего слоя`);
    }
  });

  it('сервисы не обращаются к СУБД напрямую: хранилище можно заменить, не трогая бизнес-логику', () => {
    for (const f of files('services')) {
      assert.deepEqual(requires(f).filter((r) => /\/db|node:sqlite|repositories/.test(r)), [], `${f} зависит от СУБД`);
    }
  });

  it('между модулями нет циклических зависимостей', () => {
    const graph = new Map(allFiles.map((f) => [path.join(SRC, f), requires(f).filter((r) => r.startsWith('.'))
      .map((r) => require.resolve(path.resolve(path.dirname(path.join(SRC, f)), r)))]));
    const state = new Map();
    const visit = (node, trail) => {
      if (state.get(node) === 'done') return;
      assert.notEqual(state.get(node), 'open', `цикл: ${[...trail, node].map((n) => path.relative(SRC, n)).join(' → ')}`);
      state.set(node, 'open');
      for (const next of graph.get(node) || []) visit(next, [...trail, node]);
      state.set(node, 'done');
    };
    for (const node of graph.keys()) visit(node, []);
  });

  it('слой данных (db) не зависит от верхних слоёв', () => {
    for (const f of files('db')) {
      const bad = requires(f).filter((r) => r === 'express' || /routes|services|middleware|app$/.test(r));
      assert.deepEqual(bad, [], `${f} зависит от верхнего слоя`);
    }
  });

  it('модуль безопасности (security) самодостаточен: зависит только от встроенных модулей', () => {
    for (const f of files('security')) {
      const bad = requires(f).filter((r) => !r.startsWith('node:') && !r.startsWith('./'));
      assert.deepEqual(bad, [], `${f} тянет внешние зависимости`);
    }
  });

  it('в рантайме единственная внешняя зависимость — express', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(SRC, '..', 'package.json'), 'utf8'));
    assert.deepEqual(Object.keys(pkg.dependencies), ['express']);
  });
});
