'use strict';

// Служебные выборки: статистика, журнал аудита, состояние схемы.

const TABLES = ['users', 'rooms', 'equipment', 'room_equipment', 'bookings', 'booking_series', 'booking_participants', 'notifications',
  'audit_log', 'idempotency_keys', 'sessions', 'refresh_tokens', 'activity_events', 'feedback'];

module.exports = function adminRepository({ prep }) {
  // брони считаются по предагрегату room_load (миграция 007), а не обходом таблицы
  const bookingsTotal = () => prep('SELECT COALESCE(SUM(bookings_count + cancelled_count), 0) AS n FROM room_load').get().n;
  return {
    ping: () => prep('SELECT 1').get(),
    roomLoad: () => prep('SELECT * FROM v_room_load ORDER BY booked_minutes DESC').all()
      .map((r) => ({ roomId: r.room_id, roomName: r.room_name, bookings: r.bookings_count, bookedMinutes: r.booked_minutes })),
    totals: () => prep(`
      SELECT (SELECT COUNT(*) FROM users) AS users,
             (SELECT COUNT(*) FROM rooms WHERE is_active = 1) AS rooms,
             (SELECT COALESCE(SUM(bookings_count), 0) FROM room_load) AS active_bookings,
             (SELECT COALESCE(SUM(cancelled_count), 0) FROM room_load) AS cancelled_bookings`).get(),
    activeBookings: () => prep('SELECT COALESCE(SUM(bookings_count), 0) AS n FROM room_load').get().n,
    migrations: () => prep('SELECT version, name, applied_at FROM schema_migrations ORDER BY version').all(),
    tableSizes: () => Object.fromEntries(TABLES.map((t) => [t,
      t === 'bookings' ? bookingsTotal() : prep(`SELECT COUNT(*) AS n FROM ${t}`).get().n])), // имена таблиц — константы выше
    audit: (userId, action, entity, entityId, ip) => prep(
      'INSERT INTO audit_log (user_id, action, entity, entity_id, ip) VALUES (?, ?, ?, ?, ?)').run(userId, action, entity, entityId, ip),
    auditList: (limit, offset) => ({
      total: prep('SELECT COUNT(*) AS n FROM audit_log').get().n,
      rows: prep(`SELECT a.id, a.action, a.entity, a.entity_id, a.ip, a.created_at, u.email
                  FROM audit_log a LEFT JOIN users u ON u.id = a.user_id ORDER BY a.id DESC LIMIT ? OFFSET ?`).all(limit, offset),
    }),
    findIdempotent: (userId, key) => prep('SELECT request_hash, status_code, response FROM idempotency_keys WHERE user_id = ? AND key = ?').get(userId, key),
    saveIdempotent: (userId, key, hash, status, response) => prep(
      'INSERT OR IGNORE INTO idempotency_keys (user_id, key, request_hash, status_code, response) VALUES (?, ?, ?, ?, ?)')
      .run(userId, key, hash, status, response),
  };
};
