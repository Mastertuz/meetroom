'use strict';

module.exports = function notificationsRepository({ prep }) {
  return {
    insert: (userId, bookingId, type, message) => prep(
      'INSERT INTO notifications (user_id, booking_id, type, message) VALUES (?, ?, ?, ?)').run(userId, bookingId, type, message),
    list(userId, unreadOnly, limit, offset) {
      const where = unreadOnly ? 'user_id = ? AND is_read = 0' : 'user_id = ?';
      return {
        total: prep(`SELECT COUNT(*) AS n FROM notifications WHERE ${where}`).get(userId).n,
        rows: prep(`SELECT * FROM notifications WHERE ${where} ORDER BY id DESC LIMIT ? OFFSET ?`).all(userId, limit, offset),
        unread: prep('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND is_read = 0').get(userId).n,
      };
    },
    byId: (id) => prep('SELECT * FROM notifications WHERE id = ?').get(id),
    readAll: (userId) => Number(prep('UPDATE notifications SET is_read = 1 WHERE user_id = ? AND is_read = 0').run(userId).changes),
    // фильтр по user_id: чужое уведомление выглядит как несуществующее (нет утечки факта существования)
    read: (id, userId) => Number(prep('UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?').run(id, userId).changes),
  };
};
