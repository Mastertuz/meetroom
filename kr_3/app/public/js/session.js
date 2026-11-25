// Общий экземпляр клиента и состояния для всех экранов.
import { createClient } from './api.js';
import { createStore } from './store.js';

export const store = createStore({ user: null, unread: 0, online: true });

export const client = createClient({
  fetch: (...args) => window.fetch(...args),
  onSession: (user) => store.set({ user }),
  onOnline: (online) => store.set({ online }),
  onExpired: () => store.set({ expired: Date.now() }),
});
export const api = client.request;

/** Учёт действий в интерфейсе. Ошибка учёта никогда не мешает работе; при DNT/GPC запрос не отправляется вовсе. */
export function track(event) {
  if (!store.get('user') || navigator.doNotTrack === '1' || navigator.globalPrivacyControl) return;
  api('POST', '/activity', { body: { event } }).catch(() => {});
}
