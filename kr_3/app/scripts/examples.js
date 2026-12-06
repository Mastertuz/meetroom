'use strict';

// Тестовые примеры: типичные запросы к запущенному приложению и ожидаемые ответы.
//   node scripts/examples.js [адрес]          (по умолчанию http://localhost:3000)
//   docker compose -f docker-compose.demo.yml exec app node scripts/examples.js
// Нужны демо-данные (scripts/dev-seed.js). Созданные примером брони в конце отменяются, поэтому запуск можно повторять.
const BASE = (process.argv[2] || process.env.BASE || 'http://localhost:3000').replace(/\/$/, '');
const V1 = `${BASE}/api/v1`;
const pad = (n) => String(n).padStart(2, '0');
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

function dayAhead(minDays, weekend = false) {
  const d = new Date();
  d.setDate(d.getDate() + minDays);
  while ((d.getDay() === 0 || d.getDay() === 6) !== weekend) d.setDate(d.getDate() + 1);
  return iso(d);
}

async function call(method, path, { token, body } = {}) {
  const res = await fetch(path.startsWith('http') ? path : V1 + path, {
    method,
    headers: { ...(body && { 'Content-Type': 'application/json' }), ...(token && { Authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, data };
}

const rows = [];
let failed = 0;
async function example(name, expected, run, describe = () => '') {
  let r;
  try { r = await run(); } catch (e) { r = { status: 'ошибка', data: e.message }; }
  const ok = r.status === expected;
  if (!ok) failed++;
  rows.push({ '№': rows.length + 1, 'Пример': name, 'Ожидается': expected, 'Получено': r.status, 'Итог': ok ? 'OK' : 'НЕ ТАК', 'Ответ': ok ? describe(r.data) : JSON.stringify(r.data).slice(0, 80) });
  return r;
}

(async () => {
  const day = dayAhead(2);
  const weekend = dayAhead(2, true);
  const login = (email, password) => call('POST', '/auth/login', { body: { email, password } });
  const msg = (d) => d?.error?.message ?? '';
  console.log(`Адрес: ${BASE}, день для броней: ${day}\n`);

  await example('Сервер работает', 200, () => call('GET', `${BASE}/api/health`), (d) => `статус ${d.status}`);
  await example('Список комнат без входа', 200, () => call('GET', '/rooms'), (d) => `${d.page.total} комнаты`);
  await example('Вход с неверным паролем', 401, () => login('anna@corp.ru', 'Wrong12345'), msg);
  const anna = (await example('Вход сотрудника', 200, () => login('anna@corp.ru', 'Demo12345'), (d) => d.user.name)).data?.token;
  const boris = (await login('boris@corp.ru', 'Demo12345')).data?.token;
  await example('Мои брони без входа', 401, () => call('GET', '/bookings/my'), msg);

  const book = (start, end, roomId = 1, token = anna) =>
    call('POST', '/bookings', { token, body: { roomId, title: 'Тестовый пример', start: `${day}T${start}`, end: `${day}T${end}` } });
  const created = await example('Бронь 12:00–13:00', 201, () => book('12:00', '13:00'), (d) => `бронь №${d.booking.id}, ${d.booking.roomName}`);
  const bookingId = created.data?.booking?.id;
  await example('Пересекающаяся бронь 12:30–13:30', 409, () => book('12:30', '13:30'), msg);
  await example('Бронь встык 13:00–13:30 в другую комнату', 201, () => book('13:00', '13:30', 2), (d) => `бронь №${d.booking.id}`)
    .then((r) => r.data?.booking && call('DELETE', `/bookings/${r.data.booking.id}`, { token: anna }));
  await example('Бронь в 07:00 (до начала рабочего дня)', 400, () => book('07:00', '08:00'), msg);
  await example('Бронь на 5 часов', 400, () => book('09:00', '14:00'), msg);
  await example('Бронь в выходной', 400, () => call('POST', '/bookings', { token: anna, body: { roomId: 1, title: 'Т', start: `${weekend}T10:00`, end: `${weekend}T11:00` } }), msg);
  await example('Свободные комнаты 12:00–13:00: занятой нет в списке', 200, () => call('GET', `/rooms?from=${day}T12:00&to=${day}T13:00`),
    (d) => `свободно ${d.page.total}: ${d.rooms.map((r) => r.name).join(', ')}`);
  const series = await example('Серия на 2 недели 16:00–17:00', 201,
    () => call('POST', '/bookings/series', { token: anna, body: { roomId: 4, title: 'Еженедельная встреча', start: `${day}T16:00`, end: `${day}T17:00`, weeks: 2 } }),
    (d) => d.bookings.map((b) => b.start).join(' и '));
  await example('Чужую бронь отменить нельзя', 403, () => call('DELETE', `/bookings/${bookingId}`, { token: boris }), msg);
  await example('Сотруднику статистика администратора недоступна', 403, () => call('GET', '/admin/stats', { token: anna }), msg);
  const admin = (await login('admin@meetroom.local', 'Admin12345')).data?.token;
  await example('Администратору статистика доступна', 200, () => call('GET', '/admin/stats', { token: admin }), (d) => `пользователей ${d.totals.users}, комнат ${d.totals.rooms}`);
  await example('Попытка SQL-инъекции в поиске', 200, () => call('GET', `/rooms?q=${encodeURIComponent("' OR '1'='1")}`), (d) => `найдено ${d.page.total}, ошибки нет`);
  await example('Отмена своей брони', 204, () => call('DELETE', `/bookings/${bookingId}`, { token: anna }), () => 'отменена');
  if (series.data?.seriesId) await call('DELETE', `/bookings/series/${series.data.seriesId}`, { token: anna });

  console.table(rows);
  console.log(failed ? `\nНе совпало: ${failed}` : `\nВсе ${rows.length} примеров дали ожидаемый ответ`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('Не удалось связаться с приложением:', e.message); process.exit(1); });
