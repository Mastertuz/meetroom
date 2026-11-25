// Экран «Профиль»: устройства, пароль, персональные данные, мои отзывы.
import { api, client, track } from './session.js';
import { $, el, toast, guarded, confirmDialog, show } from './dom.js';

const DEVICE = { desktop: 'Компьютер', mobile: 'Телефон', tablet: 'Планшет', bot: 'Программа', unknown: 'Устройство' };
const STATUS = { new: 'принят', in_progress: 'в работе', done: 'выполнен', rejected: 'отклонён' };
const when = (iso) => new Date(iso).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' });

export async function loadProfile() {
  const [{ sessions }, { feedback }] = await Promise.all([api('GET', '/auth/sessions'), api('GET', '/feedback/my')]);
  $('#sessionList').replaceChildren(...sessions.map((s) => el('tr', {},
    el('td', {}, `${DEVICE[s.device]}${s.browser ? `, ${s.browser}` : ''}`),
    el('td', {}, s.ip ?? '—'), el('td', {}, when(s.lastUsedAt)),
    el('td', {}, s.current ? el('span', { class: 'tag' }, 'это устройство')
      : el('button', { class: 'danger', onclick: guarded(async () => {
        await api('DELETE', `/auth/sessions/${s.id}`);
        toast('Сессия завершена');
        await loadProfile();
      }) }, 'Завершить')))));
  $('#myFeedback').replaceChildren(...feedback.map((f) => el('li', {},
    el('strong', {}, `${'★'.repeat(f.rating)}${'☆'.repeat(5 - f.rating)} `), f.message,
    el('span', { class: 'muted' }, ` — ${STATUS[f.status]}`), f.reply ? el('p', { class: 'reply' }, `Ответ: ${f.reply}`) : null)));
  show($('#myFeedbackEmpty'), feedback.length === 0);
}

async function changePassword() {
  const f = $('#passwordForm');
  const { revokedSessions } = await api('POST', '/auth/password', { body: { currentPassword: f.current.value, newPassword: f.next.value } });
  f.reset();
  toast(revokedSessions ? `Пароль изменён, завершено других сессий: ${revokedSessions}` : 'Пароль изменён');
  await loadProfile();
}

async function exportData() {
  const data = await api('GET', '/users/me/export');
  delete data.etag;
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  el('a', { href: url, download: 'meetroom-my-data.json' }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function bindProfile() {
  $('#passwordForm').addEventListener('submit', guarded(changePassword));
  $('#exportBtn').addEventListener('click', guarded(exportData));
  $('#logoutAllBtn').addEventListener('click', guarded(async () => {
    if (!(await confirmDialog('Выйти на всех устройствах, включая это?', 'Выйти везде'))) return;
    await api('POST', '/auth/logout-all');
    client.setSession(null);
  }));
  $('#deleteForm').addEventListener('submit', guarded(async () => {
    if (!(await confirmDialog('Удалить учётную запись? Будущие брони отменятся, вернуть её нельзя.', 'Удалить'))) return;
    await api('DELETE', '/users/me', { body: { password: $('#deleteForm').password.value } });
    $('#deleteForm').reset();
    client.setSession(null);
    toast('Учётная запись удалена');
  }));

  const dialog = $('#feedbackDialog');
  $('#feedbackBtn').addEventListener('click', () => { $('#feedbackForm').reset(); show($('#feedbackError'), false); dialog.showModal(); track('view.feedback'); });
  $('#feedbackCancel').addEventListener('click', () => dialog.close());
  $('#feedbackForm').addEventListener('submit', guarded(async (event) => {
    if (event.submitter?.value !== 'ok') return;
    const f = $('#feedbackForm');
    await api('POST', '/feedback', { body: { rating: Number(f.rating.value), category: f.category.value, message: f.message.value } });
    dialog.close();
    toast('Спасибо! Отзыв отправлен');
    if (location.hash === '#/profile') await loadProfile();
  }, (err) => { $('#feedbackError').textContent = err.message; show($('#feedbackError'), true); }));
}
