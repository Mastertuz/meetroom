// API-клиент: единая точка работы с сервером.
// Access-токен живёт только в памяти вкладки (XSS не найдёт его в хранилище), refresh-токен — в cookie HttpOnly, скрипту недоступен.

const BASE = '/api/v1';
const RETRY_DELAYS = [300, 900]; // мс; повторяем только безопасные запросы
const RETRY_STATUSES = new Set([502, 503, 504]);

export class ApiError extends Error {
  constructor(message, status, code, { requestId, details } = {}) {
    super(message);
    Object.assign(this, { status, code, requestId, details });
  }
}

const MESSAGES = {
  NETWORK: 'Нет связи с сервером. Проверьте подключение и повторите попытку.',
  TIMEOUT: 'Сервер не ответил вовремя. Повторите попытку.',
  SESSION: 'Сессия завершена, войдите снова',
};

/** Тело ответа или ApiError с кодом, номером запроса и подробностями. */
async function readBody(res) {
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (res.ok) return Object.assign(data, { etag: res.headers.get('ETag') || undefined });
  const e = data.error ?? {};
  const message = res.status === 429
    ? `Слишком много запросов. Повторите через ${res.headers.get('Retry-After') || 'несколько'} с.`
    : e.message || `Ошибка ${res.status}`;
  throw new ApiError(message, res.status, e.code, { requestId: e.requestId, details: e.details });
}

/**
 * @param {object} deps fetch, sleep и обработчики передаются снаружи — клиент проверяется тестами без браузера и сервера
 */
export function createClient({
  fetch, sleep = (ms) => new Promise((r) => { setTimeout(r, ms); }), timeoutMs = 10_000, onSession = () => {}, onExpired = () => {}, onOnline = () => {},
}) {
  let token = null;
  let refreshing = null; // общий промис: сколько бы запросов ни получили 401, обновление одно

  async function send(method, url, { headers, body, signal }) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort('timeout'), timeoutMs);
    const cancel = () => controller.abort('cancelled');
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      // cache: 'no-cache' — браузер перепроверяет ответ по ETag (304 без тела): данные свежие, лишних байтов нет
      const res = await fetch(url, { method, headers, cache: 'no-cache', credentials: 'same-origin', signal: controller.signal, body });
      onOnline(true);
      return res;
    } catch (err) {
      if (signal?.aborted) throw new ApiError('Запрос отменён', 0, 'CANCELLED');
      const code = controller.signal.aborted ? 'TIMEOUT' : 'NETWORK';
      onOnline(false);
      throw new ApiError(MESSAGES[code], 0, code, { details: err?.message });
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
    }
  }

  /** GET повторяется при сбое сети и 502–504 с растущей паузой; изменяющие запросы — только с ключом идемпотентности. */
  async function sendWithRetry(method, url, opts, canRetry) {
    for (let attempt = 0; ; attempt++) {
      const last = !canRetry || attempt >= RETRY_DELAYS.length;
      try {
        const res = await send(method, url, opts);
        if (last || !RETRY_STATUSES.has(res.status)) return res;
      } catch (err) {
        if (last || err.code === 'CANCELLED') throw err;
      }
      await sleep(RETRY_DELAYS[attempt]);
    }
  }

  function refresh() {
    refreshing ??= (async () => {
      const res = await send('POST', `${BASE}/auth/refresh`, { headers: { Accept: 'application/json' } });
      if (!res.ok) throw new ApiError(MESSAGES.SESSION, res.status, 'UNAUTHORIZED');
      const data = await res.json();
      setSession(data);
      return data;
    })().finally(() => { refreshing = null; });
    return refreshing;
  }

  function setSession(data) {
    token = data?.token ?? null;
    onSession(data?.user ?? null);
  }

  async function request(method, path, { body, query, idempotencyKey, etag, signal } = {}) {
    const params = Object.entries(query ?? {}).filter(([, v]) => v !== undefined && v !== '' && v !== false);
    const url = `${BASE}${path}${params.length ? `?${new URLSearchParams(params)}` : ''}`;
    const build = () => ({
      signal, body: body === undefined ? undefined : JSON.stringify(body),
      headers: {
        Accept: 'application/json',
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
        ...(token && { Authorization: `Bearer ${token}` }),
        ...(idempotencyKey && { 'Idempotency-Key': idempotencyKey }),
        ...(etag && { 'If-Match': etag }),
      },
    });
    const canRetry = method === 'GET' || Boolean(idempotencyKey);
    let res = await sendWithRetry(method, url, build(), canRetry);

    if (res.status === 401 && token) {
      try {
        await refresh(); // access-токен истёк: незаметно для пользователя получаем новый и повторяем запрос один раз
      } catch (err) {
        if (err.status === 0) throw err; // нет сети — это не повод выходить из системы
        setSession(null);
        onExpired();
        throw new ApiError(MESSAGES.SESSION, 401, 'UNAUTHORIZED');
      }
      res = await sendWithRetry(method, url, build(), canRetry);
    }
    return readBody(res);
  }

  return { request, refresh, setSession, hasSession: () => Boolean(token) };
}

/** Ключ идемпотентности: один на одну попытку пользователя, повтор при обрыве сети не создаст дубль. */
export const newKey = () => (crypto.randomUUID ? crypto.randomUUID() : `k-${Date.now()}-${Math.random().toString(16).slice(2)}`);
