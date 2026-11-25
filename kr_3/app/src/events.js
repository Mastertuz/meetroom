'use strict';

/**
 * Шина доменных событий (паттерн Observer). Сервис сообщает, ЧТО произошло, и не знает, кто на это реагирует:
 * сброс кэша, аудит, метрики и активность подключены подписчиками (src/subscribers.js).
 * События публикуются после фиксации транзакции; ошибка подписчика не ломает ответ пользователю.
 */
class EventBus {
  constructor(onError = () => {}) {
    this.handlers = new Map();
    this.onError = onError;
  }

  on(type, handler) {
    if (!this.handlers.has(type)) this.handlers.set(type, []);
    this.handlers.get(type).push(handler);
    return this;
  }

  emit(type, payload = {}) {
    for (const handler of [...(this.handlers.get(type) || []), ...(this.handlers.get('*') || [])]) {
      try {
        handler({ type, ...payload });
      } catch (err) {
        this.onError(err, type);
      }
    }
  }
}

module.exports = { EventBus };
