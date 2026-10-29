'use strict';

const express = require('express');
const { requireRole } = require('../middleware');
const { schemaVersion } = require('../db');
const { parsePage, pageInfo } = require('../http');

module.exports = function adminRouter({ db, prep, cache, startedAt, config }) {
  const router = express.Router();
  router.use(requireRole('admin'));

  // Статистика загрузки комнат — агрегирование через представление v_room_load
  router.get('/stats', (req, res) => {
    const rooms = prep('SELECT * FROM v_room_load ORDER BY booked_minutes DESC').all()
      .map((r) => ({ roomId: r.room_id, roomName: r.room_name, bookings: r.bookings_count, bookedMinutes: r.booked_minutes }));
    // счётчики броней берутся из предагрегата room_load (миграция 007): O(число комнат), а не O(число броней)
    const totals = prep(`
      SELECT (SELECT COUNT(*) FROM users) AS users,
             (SELECT COUNT(*) FROM rooms WHERE is_active = 1) AS rooms,
             (SELECT COALESCE(SUM(bookings_count), 0) FROM room_load) AS active_bookings,
             (SELECT COALESCE(SUM(cancelled_count), 0) FROM room_load) AS cancelled_bookings`).get();
    res.json({
      totals,
      rooms,
      cache: { entries: cache.store.size, ...cache.stats },
      uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
    });
  });

  // Журнал аудита (постранично)
  router.get('/audit', (req, res) => {
    const { limit, offset } = parsePage(req.query, { defaultLimit: 100, maxLimit: 500 });
    const { n } = prep('SELECT COUNT(*) AS n FROM audit_log').get();
    const events = prep(`
      SELECT a.id, a.action, a.entity, a.entity_id, a.ip, a.created_at, u.email
      FROM audit_log a LEFT JOIN users u ON u.id = a.user_id
      ORDER BY a.id DESC LIMIT ? OFFSET ?`).all(limit, offset);
    res.json({ events, page: pageInfo(req, res, { limit, offset, total: n }) });
  });

  // Состояние БД для эксплуатации: версия схемы, объёмы таблиц, политика хранения
  router.get('/db', (req, res) => {
    const count = (t) => prep(`SELECT COUNT(*) AS n FROM ${t}`).get().n; // имена таблиц — константы ниже
    // брони считаются по предагрегату, а не обходом таблицы (миграция 007)
    const bookingsTotal = () => prep('SELECT COALESCE(SUM(bookings_count + cancelled_count), 0) AS n FROM room_load').get().n;
    const tables = ['users', 'rooms', 'equipment', 'room_equipment', 'bookings', 'booking_participants',
      'notifications', 'audit_log', 'idempotency_keys'];
    res.json({
      schemaVersion: schemaVersion(db),
      migrations: prep('SELECT version, name, applied_at FROM schema_migrations ORDER BY version').all(),
      rows: Object.fromEntries(tables.map((t) => [t, t === 'bookings' ? bookingsTotal() : count(t)])),
      retention: { auditDays: config.auditRetentionDays, readNotificationsDays: config.notificationRetentionDays },
    });
  });

  return router;
};
