'use strict';

/**
 * Создаёт уведомления для списка пользователей. Вызывается внутри транзакции изменения брони,
 * поэтому уведомление и событие появляются только вместе (transactional outbox).
 */
function createNotifier(db) {
  const insert = db.prepare('INSERT INTO notifications (user_id, booking_id, type, message) VALUES (?, ?, ?, ?)');
  return function notify(userIds, bookingId, type, message) {
    for (const userId of userIds) insert.run(userId, bookingId, type, message.slice(0, 300));
  };
}

const describe = (b, roomName) => `«${b.title}», ${roomName}, ${b.start_at.slice(8, 10)}.${b.start_at.slice(5, 7)} ${b.start_at.slice(11)}–${b.end_at.slice(11)}`;

module.exports = { createNotifier, describe };
