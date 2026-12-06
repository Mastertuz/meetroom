// Клиентская логика: одностраничное приложение на ES-модулях без фреймворков.
import { newKey } from './api.js';
import { api, client, store, track } from './session.js';
import { loadProfile, bindProfile } from './profile.js';
import { loadInsights, bindInsights } from './insights.js';
import {
  $, $$, el, show, toast, guarded, confirmDialog, fmtDate, nowStr, nextWorkday, toMin, fromMin, plural,
} from './dom.js';
import { renderTimeline, freeWindows } from './timeline.js';
import { setValue } from './pickers.js';
import { createSearchFilters } from './filters.js';
import { installValidation } from './validate.js';

const state = { authMode: 'login', equipment: [], chosenEquip: new Set(), rooms: { items: [], total: 0 }, lastSearch: null, view: null };
const VIEWS = ['rooms', 'my', 'invites', 'profile', 'admin'];

// ---------- Оболочка и навигация ----------
function renderShell() {
  const user = store.get('user');
  const logged = Boolean(user);
  show($('#authView'), !logged);
  show($('#nav'), logged);
  show($('#userBox'), logged);
  show($('#feedbackBtn'), logged);
  if (!logged) {
    VIEWS.forEach((v) => show($(`#${v}View`), false));
    stopPolling();
    return;
  }
  $('#userName').textContent = `${user.name} · ${user.role === 'admin' ? 'администратор' : 'сотрудник'}`;
  show($('#adminTab'), user.role === 'admin');
  startPolling();
  track('app.open');
  route();
}

function route() {
  const user = store.get('user');
  if (!user) return;
  let view = location.hash.replace('#/', '');
  if (!VIEWS.includes(view) || (view === 'admin' && user.role !== 'admin')) view = 'rooms';
  showView(view);
}

function showView(view) {
  state.view = view;
  $$('#nav .tab').forEach((t) => {
    const active = t.dataset.view === view;
    t.classList.toggle('active', active);
    if (active) { t.setAttribute('aria-current', 'page'); t.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } else t.removeAttribute('aria-current');
  });
  VIEWS.forEach((v) => show($(`#${v}View`), v === view));
  document.title = `${{ rooms: 'Комнаты', my: 'Мои брони', invites: 'Приглашения', profile: 'Профиль', admin: 'Администрирование' }[view]} — MeetRoom`;
  const loaders = { rooms: initRooms, my: () => loadMy(true), invites: loadInvites, profile: loadProfile, admin: () => Promise.all([loadAdmin(), loadInsights()]) };
  track(`view.${view}`);
  guarded(loaders[view])();
}

async function logout() {
  if (!(await confirmDialog('Выйти из учётной записи на этом устройстве?', 'Выйти'))) return;
  await api('POST', '/auth/logout').catch(() => {}); // даже без сети выходим на этом устройстве
  client.setSession(null);
}

/** Сброс экрана при выходе: данные прежнего пользователя не должны «просачиваться» к следующему. */
function resetUi() {
  state.chosenEquip.clear();
  state.equipment = [];
  state.lastSearch = null;
  filters.reset();
  $$('dialog[open]').forEach((d) => d.close());
  closeBell();
  history.replaceState(null, '', location.pathname);
}

// ---------- Авторизация ----------
function setAuthMode(mode) {
  state.authMode = mode;
  const reg = mode === 'register';
  for (const [id, on] of [['#showLogin', !reg], ['#showRegister', reg]]) {
    $(id).classList.toggle('active', on);
    $(id).setAttribute('aria-pressed', String(on));
  }
  show($('#nameField'), reg);
  show($('#pwdHint'), reg);
  $('#authTitle').textContent = reg ? 'Регистрация' : 'Вход в систему';
  $('#authSubmit').textContent = reg ? 'Зарегистрироваться' : 'Войти';
  $('#authForm').password.autocomplete = reg ? 'new-password' : 'current-password';
  show($('#authError'), false);
}

async function submitAuth() {
  const f = $('#authForm');
  const body = { email: f.email.value, password: f.password.value };
  if (state.authMode === 'register') body.name = f.name.value;
  const opened = await api('POST', state.authMode === 'register' ? '/auth/register' : '/auth/login', { body });
  f.reset();
  client.setSession(opened);
  toast(`Добро пожаловать, ${opened.user.name}!`);
}

// ---------- Комнаты ----------
const filters = createSearchFilters({
  form: () => $('#searchForm'), onSearch: () => searchRooms(true), equipmentCount: () => state.chosenEquip.size,
  onReset: () => { state.chosenEquip.clear(); renderEquipmentChips(); },
});

async function initRooms() {
  const f = $('#searchForm');
  if (!f.date.value) setValue(f.date, nextWorkday());
  if (state.equipment.length === 0) {
    state.equipment = (await api('GET', '/equipment')).equipment;
    renderEquipmentChips();
  }
  await searchRooms(true);
}

function renderEquipmentChips() {
  const box = $('#equipmentChips');
  box.replaceChildren(...state.equipment.map((e) => {
    const id = `eq-${e.code}`;
    return el('span', { class: 'chip' },
      el('input', { type: 'checkbox', id, value: e.code, checked: state.chosenEquip.has(e.code),
        onchange: (ev) => { if (ev.target.checked) state.chosenEquip.add(e.code); else state.chosenEquip.delete(e.code); } }),
      el('label', { htmlFor: id }, e.name));
  }));
}

function roomQuery(offset) {
  const f = $('#searchForm');
  const q = { minCapacity: f.minCapacity.value || '1', q: f.q.value.trim(), sort: f.sort.value, limit: 12, offset };
  if (state.chosenEquip.size) q.equipment = [...state.chosenEquip].join(',');
  if (f.onlyFree.checked) {
    q.from = `${f.date.value}T${f.from.value}`;
    q.to = `${f.date.value}T${f.to.value}`;
  }
  return q;
}

async function searchRooms(reset = true) {
  const f = $('#searchForm');
  if (!f.date.value) setValue(f.date, nextWorkday());
  filters.updateCount();
  if (f.onlyFree.checked && f.to.value <= f.from.value) throw new Error('Время окончания должно быть позже начала');
  state.lastSearch = { date: f.date.value, from: f.from.value, to: f.to.value };
  const offset = reset ? 0 : state.rooms.items.length;
  const { rooms, page } = await api('GET', '/rooms', { query: roomQuery(offset) });
  state.rooms = { items: reset ? rooms : [...state.rooms.items, ...rooms], total: page.total };
  renderRooms();
}

function renderRooms() {
  const list = $('#roomList');
  const { items, total } = state.rooms;
  list.replaceChildren();
  $('#roomsSummary').textContent = total
    ? `Найдено ${total} ${plural(total, 'комната', 'комнаты', 'комнат')}`
    : '';
  if (items.length === 0) {
    const f = $('#searchForm');
    list.append(el('div', { class: 'empty' },
      el('p', {}, 'Подходящих комнат не найдено.'),
      f.onlyFree.checked ? el('p', { class: 'muted' }, 'Попробуйте другое время, уменьшите число мест или уберите часть оборудования.') : null,
      f.onlyFree.checked ? el('button', { type: 'button', onclick: guarded(async () => { f.onlyFree.checked = false; await searchRooms(true); }) }, 'Показать все комнаты') : null));
    show($('#moreRooms'), false);
    return;
  }
  for (const r of items) {
    list.append(el('article', { class: 'room' },
      el('h2', {}, r.name),
      el('div', { class: 'meta' }, `${r.capacity} ${plural(r.capacity, 'место', 'места', 'мест')} · ${r.floor} этаж`),
      el('ul', { class: 'tag-list', 'aria-label': 'Оборудование' },
        r.equipment.length ? r.equipment.map((e) => el('li', { class: 'tag' }, e.quantity > 1 ? `${e.name} ×${e.quantity}` : e.name))
          : el('li', { class: 'tag off' }, 'Без оборудования')),
      r.description ? el('p', { class: 'meta' }, r.description) : null,
      el('button', { class: 'primary', onclick: guarded(() => openBooking(r)) }, 'Забронировать')));
  }
  show($('#moreRooms'), items.length < total);
}

// ---------- Диалог бронирования / переноса ----------
const dlg = { room: null, booking: null, duration: 60, busy: [], chosen: new Map(), key: null, searchTimer: null };

async function openBooking(room, booking = null) {
  dlg.room = room;
  dlg.booking = booking;
  dlg.chosen = new Map((booking?.participants || []).map((p) => [p.id, p.name]));
  dlg.key = newKey();
  const f = $('#bookForm');
  f.reset();
  const s = booking
    ? { date: booking.start.slice(0, 10), from: booking.start.slice(11), to: booking.end.slice(11) }
    : (state.lastSearch || { date: nextWorkday(), from: '10:00', to: '11:00' });
  setValue(f.date, s.date); f.from.value = s.from; f.to.value = s.to;
  if (booking) f.title.value = booking.title;
  $('#bookTitle').textContent = booking ? `Перенос: ${room.name}` : `Бронирование: ${room.name}`;
  $('#bookSubmit').textContent = booking ? 'Сохранить' : 'Забронировать';
  show($('#bookError'), false);
  show($('#repeatField'), !booking); // серия задаётся только при создании
  $('#userSearch').value = '';
  show($('#userResults'), false);
  renderChosen();
  await refreshSchedule();
  $('#bookDialog').showModal();
  f.title.focus();
  track('view.booking_dialog');
}

async function refreshSchedule() {
  const f = $('#bookForm');
  if (!f.date.value || !dlg.room) return;
  const { bookings } = await api('GET', `/rooms/${dlg.room.id}/schedule`, { query: { date: f.date.value } });
  dlg.busy = bookings.filter((b) => b.id !== dlg.booking?.id); // свою бронь при переносе не считаем занятой
  drawTimeline();
}

function drawTimeline() {
  const f = $('#bookForm');
  const chosen = toMin(f.to.value || '11:00') - toMin(f.from.value || '10:00');
  if (chosen > 0) dlg.duration = chosen;
  $('#bookDur').sync?.();
  $('#timelineBox').replaceChildren(renderTimeline(dlg.busy, { from: f.from.value, to: f.to.value }, (hhmm) => {
    const dur = Math.max(15, toMin(f.to.value || '11:00') - toMin(f.from.value || '10:00')) || 60;
    f.from.value = hhmm;
    f.to.value = fromMin(Math.min(21 * 60, toMin(hhmm) + dur));
    drawTimeline();
  }));
  const dur = Math.max(15, toMin(f.to.value || '11:00') - toMin(f.from.value || '10:00'));
  const wins = freeWindows(dlg.busy, 15);
  const box = $('#freeWindows');
  box.replaceChildren();
  if (wins.length === 0) { box.append(el('p', { class: 'muted' }, 'В этот день свободного времени нет.')); return; }
  box.append(el('span', { class: 'muted' }, 'Свободные окна:'));
  for (const [s, e] of wins) {
    box.append(el('button', { type: 'button', class: 'pill', onclick: () => {
      f.from.value = fromMin(s);
      f.to.value = fromMin(Math.min(e, s + dur));
      drawTimeline();
    } }, `${fromMin(s)}–${fromMin(e)}`));
  }
}

function renderChosen() {
  const box = $('#chosenUsers');
  box.replaceChildren(...[...dlg.chosen].map(([id, name]) => el('li', { class: 'tag removable' }, name,
    el('button', { type: 'button', class: 'x', 'aria-label': `Убрать участника ${name}`, onclick: () => { dlg.chosen.delete(id); renderChosen(); } }, '×'))));
  const need = dlg.chosen.size + 1;
  const cap = dlg.room?.capacity ?? 0;
  const hint = $('#capHint');
  hint.textContent = `Участников с вами: ${need} из ${cap} ${plural(cap, 'места', 'мест', 'мест')}`;
  hint.classList.toggle('over', need > cap);
}

async function searchUsers() {
  const q = $('#userSearch').value.trim();
  const box = $('#userResults');
  if (q.length < 2) { show(box, false); return; }
  const { users } = await api('GET', '/users', { query: { q } });
  box.replaceChildren(...(users.length
    ? users.filter((u) => !dlg.chosen.has(u.id)).map((u) => el('li', { role: 'option' },
      el('button', { type: 'button', onclick: () => { dlg.chosen.set(u.id, u.name); $('#userSearch').value = ''; show(box, false); renderChosen(); $('#userSearch').focus(); } }, u.name)))
    : [el('li', { class: 'muted pad' }, 'Никого не найдено')]));
  show(box, true);
}

async function submitBooking(event) {
  if (event.submitter?.value !== 'ok') return;
  const f = $('#bookForm');
  const body = {
    title: f.title.value,
    start: `${f.date.value}T${f.from.value}`,
    end: `${f.date.value}T${f.to.value}`,
    participantIds: [...dlg.chosen.keys()],
  };
  try {
    if (dlg.booking) await api('PATCH', `/bookings/${dlg.booking.id}`, { body: { ...body, roomId: dlg.room.id } });
    else if (f.weeks.value === '1') await api('POST', '/bookings', { body: { ...body, roomId: dlg.room.id }, idempotencyKey: dlg.key });
    else await api('POST', '/bookings/series', { body: { ...body, roomId: dlg.room.id, weeks: Number(f.weeks.value) }, idempotencyKey: dlg.key });
  } catch (err) {
    // ошибка показывается внутри диалога рядом с полями, а не теряется под модальным окном
    $('#bookError').textContent = err.message;
    show($('#bookError'), true);
    dlg.key = newKey(); // данные изменятся — это уже новая попытка
    if (err.code === 'BOOKING_OVERLAP') await refreshSchedule();
    return;
  }
  $('#bookDialog').close();
  toast(dlg.booking ? 'Бронирование изменено' : f.weeks.value === '1' ? 'Комната забронирована' : 'Серия встреч создана');
  if (state.view === 'my') await loadMy(true); else await searchRooms(true);
  pollNotifications();
}

// ---------- Мои брони / Приглашения ----------
const myState = { items: [], total: 0 };

async function loadMy(reset) {
  const offset = reset ? 0 : myState.items.length;
  const { bookings, page } = await api('GET', '/bookings/my', { query: { all: $('#showAll').checked, limit: 20, offset } });
  myState.items = reset ? bookings : [...myState.items, ...bookings];
  myState.total = page.total;
  const body = $('#myBookings');
  body.replaceChildren();
  show($('#myEmpty'), myState.items.length === 0);
  const now = nowStr();
  for (const b of myState.items) {
    const editable = b.status === 'active' && b.start > now;
    body.append(el('tr', { class: b.status === 'cancelled' ? 'row-cancelled' : '' },
      el('td', {}, b.roomName), el('td', {}, `${b.title} `, b.seriesId ? el('span', { class: 'tag' }, 'еженедельно') : null), el('td', { class: 'nowrap' }, fmtDate(b.start)),
      el('td', { class: 'nowrap' }, `${b.start.slice(11)}–${b.end.slice(11)}`),
      el('td', {}, b.status === 'active' ? 'активна' : 'отменена'),
      el('td', {}, editable ? el('div', { class: 'actions-cell' },
        el('button', { onclick: guarded(() => rescheduleBooking(b)) }, 'Перенести'),
        el('button', { class: 'danger', onclick: guarded(() => cancelBooking(b)) }, 'Отменить'),
        b.seriesId ? el('button', { class: 'danger', onclick: guarded(() => cancelSeries(b)) }, 'Всю серию') : null) : null)));
  }
  show($('#moreMy'), myState.items.length < myState.total);
}

async function rescheduleBooking(b) {
  const [{ booking }, { room }] = await Promise.all([api('GET', `/bookings/${b.id}`), api('GET', `/rooms/${b.roomId}`)]);
  await openBooking(room, booking);
}

async function cancelBooking(b) {
  if (!(await confirmDialog(`Отменить бронирование «${b.title}» (${fmtDate(b.start)}, ${b.start.slice(11)})?`, 'Отменить бронь'))) return;
  await api('DELETE', `/bookings/${b.id}`);
  toast('Бронирование отменено');
  await loadMy(true);
}

async function cancelSeries(b) {
  if (!(await confirmDialog(`Отменить все будущие встречи серии «${b.title}»?`, 'Отменить серию'))) return;
  const { cancelled } = await api('DELETE', `/bookings/series/${b.seriesId}`);
  toast(`Отменено встреч: ${cancelled}`);
  await loadMy(true);
}

async function loadInvites() {
  const { bookings } = await api('GET', '/bookings/invitations', { query: { limit: 50 } });
  const body = $('#invites');
  body.replaceChildren(...bookings.map((b) => el('tr', {},
    el('td', {}, b.title), el('td', {}, b.organizer?.name ?? ''), el('td', {}, b.roomName),
    el('td', { class: 'nowrap' }, fmtDate(b.start)), el('td', { class: 'nowrap' }, `${b.start.slice(11)}–${b.end.slice(11)}`))));
  show($('#invitesEmpty'), bookings.length === 0);
}

// ---------- Уведомления ----------
let pollTimer = null;

function startPolling() {
  pollNotifications();
  clearInterval(pollTimer);
  pollTimer = setInterval(pollNotifications, 30_000);
}
function stopPolling() { clearInterval(pollTimer); pollTimer = null; }

async function pollNotifications() {
  if (!store.get('user') || document.hidden) return;
  try {
    const { unread } = await api('GET', '/notifications', { query: { unread: true, limit: 1 } });
    store.set({ unread });
  } catch { /* сеть недоступна — повторим в следующий тик */ }
}

function renderBadge(unread) {
  const badge = $('#bellBadge');
  badge.textContent = unread > 99 ? '99+' : String(unread);
  show(badge, unread > 0);
  $('#bellBtn').setAttribute('aria-label', unread ? `Уведомления: ${unread} новых` : 'Уведомления');
}

async function toggleBell() {
  const panel = $('#bellPanel');
  const open = panel.classList.contains('hidden');
  if (!open) return closeBell();
  const { notifications } = await api('GET', '/notifications', { query: { limit: 10 } });
  // улучшение У-2: уведомление — кнопка: отмечает себя прочитанным и открывает нужный раздел
  $('#bellList').replaceChildren(...notifications.map((n) => el('li', { class: n.isRead ? 'read' : 'unread' },
    el('button', { type: 'button', class: 'n-msg link', onclick: guarded(() => openNotification(n)) }, n.message),
    el('time', { class: 'muted' }, n.createdAt.slice(5, 16)))));
  show($('#bellEmpty'), notifications.length === 0);
  show(panel, true);
  $('#bellBtn').setAttribute('aria-expanded', 'true');
}
function closeBell() {
  show($('#bellPanel'), false);
  $('#bellBtn').setAttribute('aria-expanded', 'false');
}

async function openNotification(n) {
  if (!n.isRead) await api('PATCH', `/notifications/${n.id}`, { body: { isRead: true } });
  closeBell();
  location.hash = n.type === 'feedback_reply' ? '#/profile' : '#/invites';
  await pollNotifications();
}

async function readAll() {
  await api('POST', '/notifications/read-all', { body: {} });
  closeBell();
  await pollNotifications();
}

// ---------- Администрирование ----------
async function loadAdmin() {
  const [stats, rooms, eq, dbInfo] = await Promise.all([
    api('GET', '/admin/stats'), api('GET', '/rooms', { query: { limit: 100, sort: 'name' } }),
    api('GET', '/equipment'), api('GET', '/admin/db'),
  ]);
  state.equipment = eq.equipment;
  const t = stats.totals;
  const stat = (label, value) => el('div', { class: 'stat' }, el('b', {}, value), label);
  $('#stats').replaceChildren(
    stat('пользователей', t.users), stat('комнат', t.rooms),
    stat('активных броней', t.active_bookings), stat('отменено', t.cancelled_bookings),
    stat('попаданий в кэш', `${stats.cache.hits}/${stats.cache.hits + stats.cache.misses}`));

  const byId = new Map(stats.rooms.map((r) => [r.roomId, r]));
  $('#roomLoad').replaceChildren(...rooms.rooms.map((r) => {
    const load = byId.get(r.id) || { bookings: 0, bookedMinutes: 0 };
    return el('tr', {},
      el('td', {}, r.name),
      el('td', {}, r.equipment.map((e) => e.name).join(', ') || '—'),
      el('td', {}, load.bookings), el('td', {}, (load.bookedMinutes / 60).toFixed(1)),
      el('td', {}, el('div', { class: 'actions-cell' },
        el('button', { onclick: guarded(() => editEquipment(r)) }, 'Оборудование'),
        el('button', { class: 'danger', onclick: guarded(() => deactivateRoom(r)) }, 'Удалить'))));
  }));

  $('#equipmentList').replaceChildren(...eq.equipment.map((e) => el('li', { class: 'tag removable' },
    `${e.name} (${e.roomsCount})`,
    el('button', { type: 'button', class: 'x', 'aria-label': `Удалить оборудование ${e.name}`, onclick: guarded(async () => {
      if (!(await confirmDialog(`Удалить «${e.name}» из справочника?`))) return;
      await api('DELETE', `/equipment/${e.id}`);
      toast('Оборудование удалено');
      await loadAdmin();
    }) }, '×'))));

  const rows = Object.entries(dbInfo.rows).map(([k, v]) => `${k}: ${v}`).join(' · ');
  $('#dbInfo').replaceChildren(
    el('p', {}, `Версия схемы: ${dbInfo.schemaVersion} (применено миграций: ${dbInfo.migrations.length})`),
    el('p', {}, rows),
    el('p', {}, `Хранение: аудит — ${dbInfo.retention.auditDays} дн., прочитанные уведомления — ${dbInfo.retention.readNotificationsDays} дн.`));
}

async function addRoom() {
  const f = $('#roomForm');
  await api('POST', '/rooms', { body: {
    name: f.name.value, capacity: Number(f.capacity.value), floor: Number(f.floor.value), description: f.description.value,
  } });
  f.reset();
  toast('Комната добавлена');
  await loadAdmin();
}

async function addEquipment() {
  const f = $('#equipmentForm');
  await api('POST', '/equipment', { body: { code: f.code.value.trim(), name: f.name.value } });
  f.reset();
  toast('Оборудование добавлено');
  await loadAdmin();
}

let equipRoom = null;
async function editEquipment(room) {
  equipRoom = await api('GET', `/rooms/${room.id}`);
  const have = new Map(equipRoom.room.equipment.map((e) => [e.code, e.quantity]));
  $('#equipTitle').textContent = `Оборудование: ${room.name}`;
  $('#equipChecks').replaceChildren(...state.equipment.map((e) => el('label', { class: 'check' },
    el('input', { type: 'checkbox', value: e.code, checked: have.has(e.code) }), e.name)));
  $('#equipDialog').showModal();
}

async function saveEquipment(event) {
  if (event.submitter?.value !== 'ok') return;
  const codes = $$('#equipChecks input:checked').map((i) => i.value);
  await api('PUT', `/rooms/${equipRoom.room.id}/equipment`, { body: { equipment: codes.map((code) => ({ code })) } });
  $('#equipDialog').close();
  toast('Оборудование обновлено');
  await loadAdmin();
}

async function deactivateRoom(room) {
  if (!(await confirmDialog(`Удалить комнату «${room.name}»? История бронирований сохранится.`, 'Удалить'))) return;
  await api('DELETE', `/rooms/${room.id}`);
  toast('Комната удалена');
  await loadAdmin();
}

// ---------- Инициализация ----------
function bindEvents() {
  $('#showLogin').addEventListener('click', () => setAuthMode('login'));
  $('#showRegister').addEventListener('click', () => setAuthMode('register'));
  $('#authForm').addEventListener('submit', guarded(submitAuth, (err) => {
    $('#authError').textContent = err.message;
    show($('#authError'), true);
  }));
  $('#logoutBtn').addEventListener('click', guarded(logout));
  installValidation();
  window.addEventListener('hashchange', route);

  filters.bind();
  $('#moreRooms').addEventListener('click', guarded(() => searchRooms(false)));
  $('#moreMy').addEventListener('click', guarded(() => loadMy(false)));
  $('#showAll').addEventListener('change', guarded(() => loadMy(true)));

  const bf = $('#bookForm');
  bf.addEventListener('submit', guarded(submitBooking));
  bf.date.addEventListener('change', guarded(refreshSchedule));
  // улучшение по проходу сценариев (ПР30, У-1): при сдвиге начала длительность сохраняется, «До» не нужно править отдельно
  bf.from.addEventListener('change', () => {
    if (bf.from.value) bf.to.value = fromMin(Math.min(21 * 60, toMin(bf.from.value) + dlg.duration));
    drawTimeline();
  });
  bf.to.addEventListener('change', () => {
    if (bf.to.value <= bf.from.value) bf.from.value = fromMin(Math.max(8 * 60, toMin(bf.to.value) - 15));
    drawTimeline();
  });
  $('#bookCancel').addEventListener('click', () => $('#bookDialog').close());
  $('#userSearch').addEventListener('input', () => {
    clearTimeout(dlg.searchTimer);
    dlg.searchTimer = setTimeout(guarded(searchUsers), 250); // debounce: не шлём запрос на каждую букву
  });
  $('#userSearch').addEventListener('keydown', (e) => { if (e.key === 'Enter') e.preventDefault(); });

  $('#roomForm').addEventListener('submit', guarded(addRoom));
  $('#equipmentForm').addEventListener('submit', guarded(addEquipment));
  $('#equipForm').addEventListener('submit', guarded(saveEquipment));
  $('#equipCancel').addEventListener('click', () => $('#equipDialog').close());

  $('#bellBtn').addEventListener('click', guarded(toggleBell));
  $('#readAllBtn').addEventListener('click', guarded(readAll));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeBell(); });
  document.addEventListener('click', (e) => { if (!e.target.closest('.bell-wrap')) closeBell(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) pollNotifications(); });
}

// ---------- Реакции на состояние ----------
store.subscribe('user', (user, prev) => {
  if (!user && prev) resetUi();
  if (user?.id !== prev?.id) renderShell();
});
store.subscribe('unread', renderBadge);
store.subscribe('online', (online) => show($('#offline'), !online));
store.subscribe('expired', () => toast('Сессия завершена, войдите снова', true));

filters.setup();
bindEvents();
bindProfile();
bindInsights();
// Сессия живёт в cookie HttpOnly: при открытии вкладки пробуем обновить токен, иначе показываем вход
client.refresh().catch(() => renderShell());
