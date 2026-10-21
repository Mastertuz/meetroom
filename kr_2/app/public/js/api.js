// API-клиент MeetRoom: единая точка работы с сервером.
// Токен хранится в sessionStorage: живёт до закрытия вкладки и не отправляется автоматически (нет CSRF).

const BASE = '/api/v1';
export const session = { token: null, user: null };
let onUnauthorized = () => {};
export const setUnauthorizedHandler = (fn) => { onUnauthorized = fn; };

export class ApiError extends Error {
  constructor(message, status, code, requestId) {
    super(message);
    this.status = status;
    this.code = code;
    this.requestId = requestId;
  }
}

/** Выполняет запрос. Для POST создания брони можно передать idempotencyKey. */
export async function api(method, path, { body, query, idempotencyKey, etag } = {}) {
  const qs = query ? `?${new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined && v !== '' && v !== false))}` : '';
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (session.token) headers.Authorization = `Bearer ${session.token}`;
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
  if (etag) headers['If-Match'] = etag;

  let res;
  try {
    // cache: 'no-cache' — браузер каждый раз перепроверяет ответ по ETag (дёшево, 304 без тела). Без этого список комнат из
    // Cache-Control: max-age=10 показывал устаревшие данные сразу после сохранения изменений администратором.
    res = await fetch(`${BASE}${path}${qs}`, { method, headers, cache: 'no-cache', body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new ApiError('Нет связи с сервером. Проверьте подключение и повторите попытку.', 0, 'NETWORK');
  }
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && session.token) {
    onUnauthorized();
    throw new ApiError('Сессия истекла, войдите снова', 401, 'UNAUTHORIZED');
  }
  if (res.status === 429) {
    throw new ApiError(`Слишком много запросов. Повторите через ${res.headers.get('Retry-After') || 'несколько'} с.`, 429, 'TOO_MANY_REQUESTS');
  }
  if (!res.ok) throw new ApiError(data.error?.message || `Ошибка ${res.status}`, res.status, data.error?.code, data.error?.requestId);
  data.etag = res.headers.get('ETag') || undefined;
  return data;
}

export function saveSession(token, user) {
  session.token = token;
  session.user = user;
  try { sessionStorage.setItem('meetroom.token', token); } catch { /* приватный режим */ }
}

export function clearSession() {
  session.token = null;
  session.user = null;
  try { sessionStorage.removeItem('meetroom.token'); } catch { /* ignore */ }
}

export async function restoreSession() {
  let token = null;
  try { token = sessionStorage.getItem('meetroom.token'); } catch { /* ignore */ }
  if (!token) return false;
  session.token = token;
  try {
    session.user = (await api('GET', '/auth/me')).user;
    return true;
  } catch {
    clearSession();
    return false;
  }
}

/** Ключ идемпотентности: один на одну попытку пользователя, повтор при обрыве сети не создаст дубль. */
export const newKey = () => (crypto.randomUUID ? crypto.randomUUID() : `k-${Date.now()}-${Math.random().toString(16).slice(2)}`);
