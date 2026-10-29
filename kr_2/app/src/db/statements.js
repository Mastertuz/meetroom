'use strict';

/**
 * Кэш подготовленных запросов: SQL компилируется один раз, дальше используется готовый StatementSync.
 * Раньше каждый HTTP-запрос вызывал db.prepare() заново (разбор SQL + построение плана) — это измеримая доля CPU
 * на «лёгких» запросах (ПР17). Размер кэша ограничен (самый давний запрос вытесняется): вариантов SQL немного
 * (меняется только число плейсхолдеров в IN-списках, оно ограничено валидацией).
 */
function createStatementCache(db, maxEntries = 256) {
  const cache = new Map();
  return function prep(sql) {
    let stmt = cache.get(sql);
    if (stmt) {
      cache.delete(sql); // перемещаем в конец: порядок Map = порядок давности использования
    } else {
      stmt = db.prepare(sql);
      if (cache.size >= maxEntries) cache.delete(cache.keys().next().value);
    }
    cache.set(sql, stmt);
    return stmt;
  };
}

module.exports = { createStatementCache };
