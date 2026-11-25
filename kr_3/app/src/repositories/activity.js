'use strict';

module.exports = function activityRepository({ prep }) {
  const scope = 'created_at >= ? AND created_at < ?';
  return {
    insert: (e) => prep('INSERT INTO activity_events (visitor, session, event, device, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(e.visitor, e.session, e.event, e.device, e.at),
    totals: (from, to) => prep(`
      SELECT COUNT(*) AS events, COUNT(DISTINCT visitor) AS visitors, COUNT(DISTINCT session) AS sessions
      FROM activity_events WHERE ${scope}`).get(from, to),
    byDay: (from, to) => prep(`
      SELECT substr(created_at, 1, 10) AS day, COUNT(DISTINCT visitor) AS visitors, COUNT(DISTINCT session) AS sessions, COUNT(*) AS events
      FROM activity_events WHERE ${scope} GROUP BY day ORDER BY day`).all(from, to),
    byEvent: (from, to) => prep(`
      SELECT event, COUNT(*) AS events, COUNT(DISTINCT visitor) AS visitors
      FROM activity_events WHERE ${scope} GROUP BY event ORDER BY events DESC`).all(from, to),
    byDevice: (from, to) => prep(`
      SELECT device, COUNT(DISTINCT session) AS sessions FROM activity_events WHERE ${scope} GROUP BY device ORDER BY sessions DESC`).all(from, to),
    byHour: (from, to) => prep(`
      SELECT CAST(substr(created_at, 12, 2) AS INTEGER) AS hour, COUNT(*) AS events FROM activity_events WHERE ${scope} GROUP BY hour ORDER BY hour`).all(from, to),
    /** Воронка по сессиям: сессия засчитывается на шаге, если прошла и все предыдущие. */
    funnel: (from, to) => prep(`
      SELECT COUNT(*) AS opened, SUM(search) AS searched, SUM(search AND dialog) AS chose_room, SUM(search AND dialog AND booked) AS booked
      FROM (SELECT session, MAX(event = 'rooms.search') AS search, MAX(event = 'view.booking_dialog') AS dialog, MAX(event IN ('booking.created', 'series.created')) AS booked
            FROM activity_events WHERE ${scope} GROUP BY session)`).get(from, to),
    /** Средняя длительность сессии, с: от первого до последнего события (сессии с одним событием — 0). */
    sessionSeconds: (from, to) => prep(`
      SELECT CAST(COALESCE(AVG(len), 0) AS INTEGER) AS seconds FROM (
        SELECT (julianday(MAX(created_at)) - julianday(MIN(created_at))) * 86400 AS len
        FROM activity_events WHERE ${scope} GROUP BY session)`).get(from, to).seconds,
  };
};
