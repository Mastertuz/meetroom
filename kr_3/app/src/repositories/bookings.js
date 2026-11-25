'use strict';

const JOINED = `
  SELECT b.*, r.name AS room_name, r.capacity AS room_capacity, u.name AS organizer_name
  FROM bookings b JOIN rooms r ON r.id = b.room_id JOIN users u ON u.id = b.user_id`;

module.exports = function bookingsRepository({ prep }) {
  return {
    byId: (id) => prep(`${JOINED} WHERE b.id = ?`).get(id),
    participants: (id) => prep(
      'SELECT u.id, u.name FROM booking_participants p JOIN users u ON u.id = p.user_id WHERE p.booking_id = ? ORDER BY u.name').all(id),
    isParticipant: (id, userId) => Boolean(
      prep('SELECT 1 FROM booking_participants WHERE booking_id = ? AND user_id = ?').get(id, userId)),
    countFuture: (userId, now) => prep(
      `SELECT COUNT(*) AS n FROM bookings WHERE user_id = ? AND status = 'active' AND start_at > ?`).get(userId, now).n,
    /**
     * Первая бронь, пересекающаяся с [start, end). «start_at >= начало дня» (бронь не выходит за сутки — CHECK в схеме)
     * ограничивает просмотр индекса одним днём, а не всей историей комнаты (миграция 007, ПР23).
     */
    findOverlap: (roomId, start, end, exceptId = 0) => prep(`
      SELECT id, start_at, end_at FROM bookings
      WHERE room_id = ? AND status = 'active' AND id <> ? AND start_at >= ? AND start_at < ? AND end_at > ? LIMIT 1`)
      .get(roomId, exceptId, start.slice(0, 10), end, start),
    insert: (b) => Number(prep('INSERT INTO bookings (room_id, user_id, title, start_at, end_at, series_id) VALUES (?, ?, ?, ?, ?, ?)')
      .run(b.roomId, b.userId, b.title, b.start, b.end, b.seriesId ?? null).lastInsertRowid),
    update: (id, b) => prep('UPDATE bookings SET room_id = ?, title = ?, start_at = ?, end_at = ? WHERE id = ?')
      .run(b.roomId, b.title, b.start, b.end, id),
    cancel: (id) => Number(prep(`UPDATE bookings SET status = 'cancelled' WHERE id = ? AND status = 'active'`).run(id).changes),
    setParticipants(id, userIds) {
      prep('DELETE FROM booking_participants WHERE booking_id = ?').run(id);
      for (const userId of userIds) prep('INSERT INTO booking_participants (booking_id, user_id) VALUES (?, ?)').run(id, userId);
    },
    insertSeries: (userId, weeks) => Number(
      prep('INSERT INTO booking_series (user_id, weeks) VALUES (?, ?)').run(userId, weeks).lastInsertRowid),
    seriesOwner: (id) => prep('SELECT user_id FROM booking_series WHERE id = ?').get(id)?.user_id,
    seriesFuture: (id, now) => prep(`${JOINED} WHERE b.series_id = ? AND b.status = 'active' AND b.start_at > ? ORDER BY b.start_at`).all(id, now),
    futureOfUser: (userId, now) => prep(`${JOINED} WHERE b.user_id = ? AND b.status = 'active' AND b.start_at > ? ORDER BY b.start_at`).all(userId, now),
    /**
     * Мои брони. «Предстоящие»: бронь целиком в одном дне, поэтому end_at > сейчас означает start_at >= сегодняшняя дата;
     * нижняя граница ограничивает просмотр индекса (user_id, start_at) предстоящими бронями вместо всей истории.
     */
    mine(userId, { all, now, limit, offset }) {
      const where = `b.user_id = ? ${all ? '' : `AND b.status = 'active' AND b.start_at >= ? AND b.end_at > ?`}`;
      const params = all ? [userId] : [userId, now.slice(0, 10), now];
      return {
        total: prep(`SELECT COUNT(*) AS n FROM bookings b WHERE ${where}`).get(...params).n,
        rows: prep(`SELECT b.*, r.name AS room_name FROM bookings b JOIN rooms r ON r.id = b.room_id
                    WHERE ${where} ORDER BY b.start_at LIMIT ? OFFSET ?`).all(...params, limit, offset),
      };
    },
    /**
     * Приглашения. CROSS JOIN фиксирует порядок: сначала предстоящие брони (индекс idx_bookings_start_active), затем проверка
     * участия по (user_id, booking_id). Просматриваются только будущие брони, а не вся история участий пользователя.
     */
    invitations(userId, { now, limit, offset }) {
      const base = `FROM bookings b CROSS JOIN booking_participants p ON p.booking_id = b.id JOIN rooms r ON r.id = b.room_id
                    JOIN users u ON u.id = b.user_id WHERE p.user_id = ? AND b.status = 'active' AND b.start_at >= ? AND b.end_at > ?`;
      const params = [userId, now.slice(0, 10), now];
      return {
        total: prep(`SELECT COUNT(*) AS n ${base}`).get(...params).n,
        rows: prep(`SELECT b.*, r.name AS room_name, u.name AS organizer_name ${base} ORDER BY b.start_at LIMIT ? OFFSET ?`)
          .all(...params, limit, offset),
      };
    },
    schedule: (roomId, date) => prep(`
      SELECT b.id, b.title, b.start_at, b.end_at, u.name AS user_name
      FROM bookings b JOIN users u ON u.id = b.user_id
      WHERE b.room_id = ? AND b.status = 'active' AND b.start_at >= ? AND b.start_at < ?
      ORDER BY b.start_at`).all(roomId, `${date} 00:00`, `${date} 24:00`),
    exportOf: (userId) => prep(`
      SELECT r.name AS room, b.title, b.start_at AS start, b.end_at AS end, b.status, b.created_at AS createdAt
      FROM bookings b JOIN rooms r ON r.id = b.room_id WHERE b.user_id = ? ORDER BY b.start_at`).all(userId),
  };
};
