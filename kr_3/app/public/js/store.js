// Состояние приложения: одно место хранения и подписка на изменения (Observer). Компоненты не передают данные друг другу.

/** @param {object} initial начальное состояние */
export function createStore(initial) {
  let state = { ...initial };
  const listeners = new Map(); // ключ состояния -> функции
  return {
    get: (key) => state[key],
    set(patch) {
      const prev = state;
      state = { ...state, ...patch };
      for (const key of Object.keys(patch)) {
        if (Object.is(prev[key], state[key])) continue; // значение не изменилось — лишней перерисовки нет
        for (const fn of listeners.get(key) || []) fn(state[key], prev[key]);
      }
    },
    subscribe(key, fn) {
      if (!listeners.has(key)) listeners.set(key, new Set());
      listeners.get(key).add(fn);
      return () => listeners.get(key).delete(fn);
    },
  };
}
