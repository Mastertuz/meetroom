'use strict';

// Клиентская логика MeetRoom: SPA без фреймворков.
// Весь пользовательский текст выводится через textContent — защита от XSS.

const $ = (sel) => document.querySelector(sel);
const state = { token: null, user: null, authMode: 'login', lastSearch: null };

// ---------- API-клиент ----------
async function api(method, url, body) {
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (state.token) headers.Authorization = `Bearer ${state.token}`;
  const res = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && state.token) {
    logout();
    throw new Error('Сессия истекла, войдите снова');
  }
  if (!res.ok) throw new Error(data.error?.message || `Ошибка ${res.status}`);
  return data;
}

// ---------- Утилиты ----------
let toastTimer;
function toast(message, isError = false) {
  const el = $('#toast');
  el.textContent = message;
  el.classList.toggle('error', isError);
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 4000);
}

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') node.className = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node[k] = v;
  }
  for (const c of children) node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return node;
}

const pad = (n) => String(n).padStart(2, '0');
function nextWorkday() {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
const fmtDate = (s) => s.slice(0, 10).split('-').reverse().join('.');

/** Обёртка обработчиков: блокирует кнопку на время запроса и показывает ошибки. */
function guarded(fn) {
  return async (event) => {
    event?.preventDefault?.();
    const btn = event?.submitter || (event?.currentTarget instanceof HTMLButtonElement ? event.currentTarget : null);
    if (btn) btn.disabled = true;
    try { await fn(event); } catch (err) { toast(err.message, true); } finally { if (btn) btn.disabled = false; }
  };
}

// ---------- Сессия ----------
// Токен хранится в sessionStorage: живёт до закрытия вкладки, не уходит на сервер автоматически (нет CSRF).
function saveSession(token, user) {
  state.token = token;
  state.user = user;
  try { sessionStorage.setItem('meetroom.token', token); } catch { /* приватный режим */ }
  renderShell();
}

function logout() {
  state.token = null;
  state.user = null;
  try { sessionStorage.removeItem('meetroom.token'); } catch { /* ignore */ }
  renderShell();
}

async function restoreSession() {
  let token = null;
  try { token = sessionStorage.getItem('meetroom.token'); } catch { /* ignore */ }
  if (!token) return renderShell();
  state.token = token;
  try {
    const { user } = await api('GET', '/api/auth/me');
    state.user = user;
  } catch {
    state.token = null;
  }
  renderShell();
}

function renderShell() {
  const logged = Boolean(state.user);
  $('#authView').classList.toggle('hidden', logged);
  $('#nav').classList.toggle('hidden', !logged);
  $('#userBox').classList.toggle('hidden', !logged);
  if (!logged) {
    ['#roomsView', '#myView', '#adminView'].forEach((s) => $(s).classList.add('hidden'));
    return;
  }
  $('#userName').textContent = `${state.user.name} (${state.user.role === 'admin' ? 'администратор' : 'сотрудник'})`;
  $('#adminTab').classList.toggle('hidden', state.user.role !== 'admin');
  showView('rooms');
}

// ---------- Навигация ----------
function showView(view) {
  document.querySelectorAll('#nav .tab').forEach((t) => t.classList.toggle('active', t.dataset.view === view));
  $('#roomsView').classList.toggle('hidden', view !== 'rooms');
  $('#myView').classList.toggle('hidden', view !== 'my');
  $('#adminView').classList.toggle('hidden', view !== 'admin');
  const loaders = { rooms: searchRooms, my: loadMyBookings, admin: loadAdmin };
  guarded(loaders[view])();
}

// ---------- Авторизация ----------
function setAuthMode(mode) {
  state.authMode = mode;
  const reg = mode === 'register';
  $('#showLogin').classList.toggle('active', !reg);
  $('#showRegister').classList.toggle('active', reg);
  $('#nameField').classList.toggle('hidden', !reg);
  $('#pwdHint').classList.toggle('hidden', !reg);
  $('#authSubmit').textContent = reg ? 'Зарегистрироваться' : 'Войти';
  $('#authForm').password.autocomplete = reg ? 'new-password' : 'current-password';
}

async function submitAuth() {
  const f = $('#authForm');
  const body = { email: f.email.value, password: f.password.value };
  if (state.authMode === 'register') body.name = f.name.value;
  const url = state.authMode === 'register' ? '/api/auth/register' : '/api/auth/login';
  const { token, user } = await api('POST', url, body);
  f.reset();
  saveSession(token, user);
  toast(`Добро пожаловать, ${user.name}!`);
}

// ---------- Комнаты ----------
async function searchRooms() {
  const f = $('#searchForm');
  if (!f.date.value) f.date.value = nextWorkday();
  const params = new URLSearchParams({ minCapacity: f.minCapacity.value || '1' });
  if (f.projector.checked) params.set('projector', 'true');
  if (f.onlyFree.checked) {
    params.set('from', `${f.date.value}T${f.from.value}`);
    params.set('to', `${f.date.value}T${f.to.value}`);
  }
  state.lastSearch = { date: f.date.value, from: f.from.value, to: f.to.value };
  const { rooms } = await api('GET', `/api/rooms?${params}`);
  renderRooms(rooms);
}

function renderRooms(rooms) {
  const list = $('#roomList');
  list.replaceChildren();
  if (rooms.length === 0) {
    list.append(el('p', { class: 'muted' }, 'Подходящих свободных комнат не найдено.'));
    return;
  }
  for (const r of rooms) {
    list.append(el('div', { class: 'room' },
      el('h3', {}, r.name),
      el('div', { class: 'meta' }, `${r.capacity} мест · ${r.floor} этаж`),
      el('div', {}, el('span', { class: `badge ${r.hasProjector ? 'ok' : 'off'}` }, r.hasProjector ? 'Проектор' : 'Без проектора')),
      el('div', { class: 'meta' }, r.description || ''),
      el('button', { class: 'primary', onclick: guarded(() => openBooking(r)) }, 'Забронировать'),
    ));
  }
}

// ---------- Бронирование ----------
let currentRoom = null;

async function openBooking(room) {
  currentRoom = room;
  const f = $('#bookForm');
  const s = state.lastSearch || { date: nextWorkday(), from: '10:00', to: '11:00' };
  f.reset();
  f.date.value = s.date;
  f.from.value = s.from;
  f.to.value = s.to;
  $('#bookTitle').textContent = `Бронирование: ${room.name}`;
  await renderSchedule();
  $('#bookDialog').showModal();
  f.title.focus();
}

async function renderSchedule() {
  const date = $('#bookForm').date.value;
  const box = $('#schedule');
  box.replaceChildren();
  if (!date || !currentRoom) return;
  const { bookings } = await api('GET', `/api/rooms/${currentRoom.id}/schedule?date=${date}`);
  box.append(el('div', { class: 'muted' }, bookings.length ? `Занято ${fmtDate(date)}:` : `${fmtDate(date)} комната свободна весь день`));
  for (const b of bookings) {
    box.append(el('div', { class: 'slot' }, `${b.start.slice(11)}–${b.end.slice(11)} · ${b.title} (${b.userName})`));
  }
}

async function submitBooking(event) {
  if (event.submitter?.value !== 'ok') return;
  const f = $('#bookForm');
  await api('POST', '/api/bookings', {
    roomId: currentRoom.id,
    title: f.title.value,
    start: `${f.date.value}T${f.from.value}`,
    end: `${f.date.value}T${f.to.value}`,
  });
  $('#bookDialog').close();
  toast('Комната забронирована');
  await searchRooms();
}

// ---------- Мои брони ----------
async function loadMyBookings() {
  const all = $('#showAll').checked ? '?all=true' : '';
  const { bookings } = await api('GET', `/api/bookings/my${all}`);
  const body = $('#myBookings');
  body.replaceChildren();
  $('#myEmpty').classList.toggle('hidden', bookings.length > 0);
  const now = new Date();
  const nowStr = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
  for (const b of bookings) {
    const cancellable = b.status === 'active' && b.start > nowStr;
    body.append(el('tr', {},
      el('td', {}, b.roomName),
      el('td', {}, b.title),
      el('td', {}, fmtDate(b.start)),
      el('td', {}, `${b.start.slice(11)}–${b.end.slice(11)}`),
      el('td', {}, b.status === 'active' ? 'активна' : 'отменена'),
      el('td', {}, cancellable
        ? el('button', { class: 'danger', onclick: guarded(() => cancelBooking(b.id)) }, 'Отменить')
        : ''),
    ));
  }
}

async function cancelBooking(id) {
  if (!confirm('Отменить бронирование?')) return;
  await api('DELETE', `/api/bookings/${id}`);
  toast('Бронирование отменено');
  await loadMyBookings();
}

// ---------- Администрирование ----------
async function loadAdmin() {
  const data = await api('GET', '/api/admin/stats');
  const t = data.totals;
  const stat = (label, value) => el('div', { class: 'stat' }, el('b', {}, value), label);
  $('#stats').replaceChildren(
    stat('пользователей', t.users), stat('комнат', t.rooms),
    stat('активных броней', t.active_bookings), stat('отменено', t.cancelled_bookings),
    stat('попаданий в кэш', `${data.cache.hits}/${data.cache.hits + data.cache.misses}`),
  );
  const body = $('#roomLoad');
  body.replaceChildren();
  for (const r of data.rooms) {
    body.append(el('tr', {},
      el('td', {}, r.roomName),
      el('td', {}, r.bookings),
      el('td', {}, (r.bookedMinutes / 60).toFixed(1)),
      el('td', {}, el('button', { class: 'danger', onclick: guarded(() => deactivateRoom(r)) }, 'Удалить')),
    ));
  }
}

async function addRoom() {
  const f = $('#roomForm');
  await api('POST', '/api/rooms', {
    name: f.name.value,
    capacity: Number(f.capacity.value),
    floor: Number(f.floor.value),
    description: f.description.value,
    hasProjector: f.hasProjector.checked,
  });
  f.reset();
  toast('Комната добавлена');
  await loadAdmin();
}

async function deactivateRoom(room) {
  if (!confirm(`Удалить комнату «${room.roomName}»? История бронирований сохранится.`)) return;
  await api('DELETE', `/api/rooms/${room.roomId}`);
  toast('Комната удалена');
  await loadAdmin();
}

// ---------- Инициализация ----------
document.addEventListener('DOMContentLoaded', () => {
  $('#showLogin').addEventListener('click', () => setAuthMode('login'));
  $('#showRegister').addEventListener('click', () => setAuthMode('register'));
  $('#authForm').addEventListener('submit', guarded(submitAuth));
  $('#logoutBtn').addEventListener('click', logout);
  document.querySelectorAll('#nav .tab').forEach((t) => t.addEventListener('click', () => showView(t.dataset.view)));
  $('#searchForm').addEventListener('submit', guarded(searchRooms));
  $('#bookForm').addEventListener('submit', guarded(submitBooking));
  $('#bookForm').date.addEventListener('change', guarded(renderSchedule));
  $('#bookCancel').addEventListener('click', () => $('#bookDialog').close());
  $('#showAll').addEventListener('change', guarded(loadMyBookings));
  $('#roomForm').addEventListener('submit', guarded(addRoom));
  restoreSession();
});
