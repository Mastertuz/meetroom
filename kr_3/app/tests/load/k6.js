// Нагрузочные профили (ПР25) для k6. Запуск против стенда:
//   docker run --rm -i --network <сеть> -e BASE=https://nginx:8443 -e PROFILE=ramp grafana/k6:0.55.0 run - < tests/load/k6.js
// PROFILE: smoke — проверка сценария, ramp — ступенчатый рост до 100 пользователей, spike — резкий всплеск, soak — длительная нагрузка.
import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter } from 'k6/metrics';

const BASE = `${__ENV.BASE || 'http://localhost:3000'}/api/v1`;
const PROFILES = {
  smoke: [{ duration: '10s', target: 2 }],
  ramp: [{ duration: '20s', target: 20 }, { duration: '30s', target: 50 }, { duration: '30s', target: 100 }, { duration: '20s', target: 100 }, { duration: '10s', target: 0 }],
  spike: [{ duration: '15s', target: 10 }, { duration: '5s', target: 200 }, { duration: '30s', target: 200 }, { duration: '5s', target: 10 }, { duration: '20s', target: 10 }],
  soak: [{ duration: '20s', target: 30 }, { duration: __ENV.SOAK || '10m', target: 30 }, { duration: '10s', target: 0 }],
};
const conflicts = new Counter('booking_conflicts');

export const options = {
  insecureSkipTLSVerify: true, // стенд с самоподписанным сертификатом
  stages: PROFILES[__ENV.PROFILE || 'smoke'],
  thresholds: { // порог качества: при нарушении k6 завершается с ошибкой — так он работает в конвейере
    'http_req_duration{kind:read}': ['p(95)<200'],
    'http_req_duration{kind:write}': ['p(95)<400'],
    'checks': ['rate>0.99'],
  },
};

const json = (token) => ({ headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0 (Macintosh) Chrome/131 Safari', ...(token && { Authorization: `Bearer ${token}` }) } });
const pad = (n) => String(n).padStart(2, '0');
function workdays(count) {
  const out = [];
  for (let d = new Date(Date.now() + 864e5); out.length < count; d = new Date(d.getTime() + 864e5)) if (d.getDay() % 6) out.push(d.toISOString().slice(0, 10));
  return out;
}

export function setup() {
  const stamp = Date.now();
  const tokens = [];
  for (let i = 0; i < 20; i++) {
    const r = http.post(`${BASE}/auth/register`, JSON.stringify({ email: `k6-${stamp}-${i}@demo.test`, name: `Нагрузка ${i}`, password: 'Password123' }), json());
    if (r.status === 201) tokens.push(r.json('token'));
  }
  if (!tokens.length) throw new Error('не удалось создать пользователей: поднимите лимиты стенда (API_RATE, REGISTER_MAX)');
  return { tokens, days: workdays(15) };
}

const pick = (a) => a[Math.floor(Math.random() * a.length)];
export default function scenario({ tokens, days }) {
  const opts = json(tokens[__VU % tokens.length]);
  const read = (path) => check(http.get(BASE + path, { ...opts, tags: { kind: 'read', name: path.split('?')[0].replace(/\d+/, ':id') } }), { 'чтение 200': (r) => r.status === 200 });
  const day = pick(days);
  const dice = Math.random();
  if (dice < 0.45) read(`/rooms?minCapacity=${1 + Math.floor(Math.random() * 10)}`);
  else if (dice < 0.6) read(`/rooms?from=${day}T10:00&to=${day}T11:00`);
  else if (dice < 0.75) read(`/rooms/${1 + Math.floor(Math.random() * 4)}/schedule?date=${day}`);
  else if (dice < 0.9) read('/bookings/my');
  else {
    const h = 8 + Math.floor(Math.random() * 12);
    const body = { roomId: 1 + Math.floor(Math.random() * 4), title: 'Нагрузка', start: `${day}T${pad(h)}:00`, end: `${day}T${pad(h)}:15` };
    const r = http.post(`${BASE}/bookings`, JSON.stringify(body), { ...opts, tags: { kind: 'write', name: 'POST /bookings' }, responseCallback: http.expectedStatuses(201, 400, 409) });
    if (r.status === 409) conflicts.add(1);
    // 409 — время занято, 400 — квота 5 броней: это ответы бизнес-правил, а не сбои
    check(r, { 'запись: создано или отказ по правилам': (x) => [201, 400, 409].includes(x.status) });
    if (r.status === 201) http.del(`${BASE}/bookings/${r.json('booking.id')}`, null, { ...opts, tags: { kind: 'write', name: 'DELETE /bookings/:id' } });
  }
  sleep(Number(__ENV.THINK || 0.1));
}
