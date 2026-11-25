// Администрирование: активность, отзывы, пользователи.
import { api, store } from './session.js';
import { $, el, toast, guarded, confirmDialog, fmtDate } from './dom.js';

const EVENTS = {
  'app.open': 'Открыли приложение', 'user.login': 'Вошли', 'user.registered': 'Зарегистрировались', 'rooms.search': 'Искали комнату',
  'view.rooms': 'Раздел «Комнаты»', 'view.my': 'Раздел «Мои брони»', 'view.invites': 'Раздел «Приглашения»', 'view.admin': 'Администрирование',
  'view.profile': 'Раздел «Профиль»', 'view.booking_dialog': 'Открыли форму брони', 'view.feedback': 'Открыли форму отзыва',
  'booking.created': 'Создали бронь', 'booking.updated': 'Перенесли бронь', 'booking.cancelled': 'Отменили бронь', 'series.created': 'Создали серию',
  'feedback.created': 'Оставили отзыв',
};
const DEVICES = { desktop: 'Компьютер', mobile: 'Телефон', tablet: 'Планшет', bot: 'Программы', unknown: 'Не определено' };
const CATEGORY = { bug: 'ошибка', idea: 'идея', usability: 'удобство', other: 'другое' };
const STATUS = { new: 'новый', in_progress: 'в работе', done: 'выполнен', rejected: 'отклонён' };

/** Строка-полоса: подпись, полоса доли (ширина через <progress> — CSP запрещает встроенные стили), значение. */
const bar = (label, value, max, suffix = '') => el('div', { class: 'bar' },
  el('span', {}, label), el('progress', { max: max || 1, value, 'aria-label': label }), el('b', {}, `${value}${suffix}`));
const duration = (s) => (s < 60 ? `${s} с` : `${Math.floor(s / 60)} мин ${s % 60} с`);

export async function loadInsights() {
  const days = $('#activityDays').value;
  const [r, fb, us] = await Promise.all([
    api('GET', '/admin/activity', { query: { days } }),
    api('GET', '/admin/feedback', { query: { limit: 20 } }),
    api('GET', '/admin/users', { query: { q: $('#usersSearch').value.trim(), limit: 20 } }),
  ]);
  const stat = (label, value) => el('div', { class: 'stat' }, el('b', {}, value), label);
  $('#activityTotals').replaceChildren(
    stat('пользователей', r.totals.visitors), stat('сессий', r.totals.sessions),
    stat('средняя сессия', duration(r.totals.avgSessionSeconds)), stat('действий', r.totals.events),
    stat('оценка (средняя)', fb.summary.average ?? '—'), stat('довольны (4–5)', fb.summary.csat === null ? '—' : `${fb.summary.csat}%`));
  const f = r.funnel;
  $('#activityFunnel').replaceChildren(
    bar('Открыли', f.opened, f.opened), bar('Искали комнату', f.searched, f.opened),
    bar('Открыли форму', f.choseRoom, f.opened), bar('Забронировали', f.booked, f.opened));
  const maxD = Math.max(1, ...r.devices.map((d) => d.sessions));
  $('#activityDevices').replaceChildren(...r.devices.map((d) => bar(DEVICES[d.device], d.sessions, maxD)));
  const top = r.byEvent.slice(0, 8);
  $('#activityEvents').replaceChildren(...top.map((e) => bar(EVENTS[e.event] ?? e.event, e.events, top[0].events)));
  $('#activityDaysTable').replaceChildren(...r.byDay.map((d) => el('tr', {},
    el('td', {}, fmtDate(d.day)), el('td', {}, d.visitors), el('td', {}, d.sessions), el('td', {}, d.events))));
  renderFeedback(fb);
  renderUsers(us.users);
}

function renderFeedback({ feedback, summary }) {
  $('#feedbackSummary').textContent = summary.total
    ? `Отзывов: ${summary.total}, не разобрано: ${summary.unprocessed}`
    : 'Отзывов пока нет.';
  $('#feedbackList').replaceChildren(...feedback.map((x) => {
    const status = el('select', { 'aria-label': 'Статус отзыва' }, Object.entries(STATUS).map(([v, t]) => el('option', { value: v, selected: v === x.status }, t)));
    const reply = el('input', { maxLength: 1000, value: x.reply ?? '', placeholder: 'Ответ автору', 'aria-label': 'Ответ автору' });
    return el('li', { class: 'feedback' },
      el('p', {}, el('strong', {}, `${'★'.repeat(x.rating)}${'☆'.repeat(5 - x.rating)} `), x.message),
      el('p', { class: 'muted' }, `${CATEGORY[x.category]} · ${x.author ?? 'автор удалён'} · ${x.createdAt.slice(0, 16)}`),
      el('div', { class: 'row' }, status, reply, el('button', { onclick: guarded(async () => {
        await api('PATCH', `/admin/feedback/${x.id}`, { body: { status: status.value, ...(reply.value.trim() && { reply: reply.value.trim() }) } });
        toast('Отзыв обновлён');
        await loadInsights();
      }) }, 'Сохранить')));
  }));
}

function renderUsers(users) {
  $('#usersList').replaceChildren(...users.map((u) => el('tr', {},
    el('td', {}, u.name), el('td', {}, u.email), el('td', {}, u.role === 'admin' ? 'администратор' : 'сотрудник'),
    el('td', {}, u.isActive ? 'активен' : 'заблокирован'),
    el('td', {}, u.id === store.get('user')?.id ? null : el('div', { class: 'actions-cell' },
      el('button', { onclick: guarded(() => patchUser(u, { role: u.role === 'admin' ? 'user' : 'admin' }, `Сменить роль: ${u.name}?`)) }, 'Сменить роль'),
      el('button', { class: 'danger', onclick: guarded(() => patchUser(u, { isActive: !u.isActive }, `${u.isActive ? 'Заблокировать' : 'Разблокировать'}: ${u.name}?`)) },
        u.isActive ? 'Заблокировать' : 'Разблокировать'))))));
}

async function patchUser(u, body, question) {
  if (!(await confirmDialog(question))) return;
  await api('PATCH', `/admin/users/${u.id}`, { body });
  toast('Учётная запись обновлена');
  await loadInsights();
}

export function bindInsights() {
  $('#activityDays').addEventListener('change', guarded(loadInsights));
  $('#usersForm').addEventListener('submit', guarded(loadInsights));
}
