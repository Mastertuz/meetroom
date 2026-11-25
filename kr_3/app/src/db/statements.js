'use strict';

/**
 * Кэш подготовленных запросов: SQL компилируется один раз, дальше используется готовый StatementSync.
 * Размер кэша ограничен (самый давний запрос вытесняется): вариантов SQL немного (меняется только число
 * плейсхолдеров в IN-списках, оно ограничено валидацией).
 *
 * onQuery(sql, seconds) — необязательный наблюдатель: измеряет время каждого запроса (метрики БД и журнал медленных
 * запросов, ПР28). Без наблюдателя запросы возвращаются как есть, без обёртки.
 */
function createStatementCache(db, maxEntries = 256, onQuery = null) {
  const cache = new Map();

  function instrument(stmt, sql) {
    const timed = (method) => (...args) => {
      const started = process.hrtime.bigint();
      try {
        return stmt[method](...args);
      } finally {
        onQuery(sql, Number(process.hrtime.bigint() - started) / 1e9);
      }
    };
    return { get: timed('get'), all: timed('all'), run: timed('run') };
  }

  return function prep(sql) {
    let stmt = cache.get(sql);
    if (stmt) {
      cache.delete(sql); // перемещаем в конец: порядок Map = порядок давности использования
    } else {
      stmt = db.prepare(sql);
      if (onQuery) stmt = instrument(stmt, sql);
      if (cache.size >= maxEntries) cache.delete(cache.keys().next().value);
    }
    cache.set(sql, stmt);
    return stmt;
  };
}

module.exports = { createStatementCache };
