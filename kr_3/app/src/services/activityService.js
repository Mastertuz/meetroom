'use strict';

const crypto = require('node:crypto');
const { formatLocal } = require('../time');

// События интерфейса, которые разрешено присылать клиенту (белый список: произвольные строки в журнал не попадут)
const CLIENT_EVENTS = new Set(['view.rooms', 'view.my', 'view.invites', 'view.admin', 'view.profile', 'view.booking_dialog', 'view.feedback', 'app.open']);

/**
 * Сбор активности. Псевдоним посетителя = HMAC(секрет, id + месяц): внутри месяца можно посчитать уникальных пользователей,
 * но восстановить человека по журналу или связать его действия за разные месяцы без секрета нельзя.
 * Запись буферизуется: одно обращение к диску на пачку событий вместо одного на каждое действие.
 */
function createActivityService({ repos, config, clock }) {
  const buffer = [];
  const key = crypto.createHmac('sha256', config.jwtSecret).update('activity-pseudonym').digest();
  const alias = (value) => crypto.createHmac('sha256', key).update(value).digest('hex').slice(0, 16);
  let dropped = 0;

  function flush() {
    if (buffer.length === 0) return 0;
    const batch = buffer.splice(0);
    repos.transaction(() => batch.forEach((e) => repos.activity.insert(e)));
    return batch.length;
  }

  function record(actor, event) {
    if (!config.activityEnabled || actor.doNotTrack || !actor.user || !actor.sessionId) return false;
    if (buffer.length >= config.activityBufferMax) { dropped++; return false; } // память важнее полноты статистики
    const at = formatLocal(clock());
    const seconds = String(clock().getSeconds()).padStart(2, '0');
    buffer.push({
      visitor: alias(`u:${actor.user.id}:${at.slice(0, 7)}`), session: alias(`s:${actor.sessionId}`),
      event, device: actor.device, at: `${at}:${seconds}`,
    });
    return true;
  }

  function report(days) {
    flush();
    const now = clock();
    const start = new Date(now);
    start.setDate(start.getDate() - days + 1);
    const from = `${formatLocal(start).slice(0, 10)} 00:00:00`;
    const to = `${formatLocal(now)}:60`; // строковая верхняя граница: включает текущую минуту целиком
    const a = repos.activity;
    const totals = a.totals(from, to);
    const devices = a.byDevice(from, to);
    const funnel = a.funnel(from, to);
    return {
      period: { from: from.slice(0, 10), to: to.slice(0, 10), days },
      totals: { ...totals, avgSessionSeconds: a.sessionSeconds(from, to) },
      byDay: a.byDay(from, to), byEvent: a.byEvent(from, to), byHour: a.byHour(from, to), devices,
      funnel: { opened: funnel.opened, searched: funnel.searched ?? 0, choseRoom: funnel.chose_room ?? 0, booked: funnel.booked ?? 0 },
      dropped,
    };
  }

  const trackClient = (actor, event) => CLIENT_EVENTS.has(event) && record(actor, event);

  return { record, trackClient, report, flush, CLIENT_EVENTS };
}

module.exports = { createActivityService };
