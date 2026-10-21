'use strict';

/**
 * Простой in-memory кэш с TTL и инвалидацией по префиксу.
 * Используется для часто читаемых и редко меняющихся данных (список комнат, расписание).
 */
class TTLCache {
  constructor({ ttlMs = 30_000, maxEntries = 1000 } = {}) {
    this.ttlMs = ttlMs;
    this.maxEntries = maxEntries;
    this.store = new Map();
    this.stats = { hits: 0, misses: 0 };
  }

  get(key) {
    const entry = this.store.get(key);
    if (!entry || entry.expires < Date.now()) {
      if (entry) this.store.delete(key);
      this.stats.misses++;
      return undefined;
    }
    this.stats.hits++;
    return entry.value;
  }

  set(key, value) {
    if (this.store.size >= this.maxEntries) {
      // вытесняем самую старую запись (Map сохраняет порядок вставки)
      this.store.delete(this.store.keys().next().value);
    }
    this.store.set(key, { value, expires: Date.now() + this.ttlMs });
  }

  /** Получить из кэша или вычислить и сохранить. */
  wrap(key, compute) {
    const cached = this.get(key);
    if (cached !== undefined) return cached;
    const value = compute();
    this.set(key, value);
    return value;
  }

  invalidate(prefix = '') {
    for (const key of this.store.keys()) {
      if (key.startsWith(prefix)) this.store.delete(key);
    }
  }
}

module.exports = { TTLCache };
