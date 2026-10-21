'use strict';

const express = require('express');
const { requireRole } = require('../middleware');
const { schemaVersion } = require('../db');
const { parsePage, pageInfo } = require('../http');

module.exports = function adminRouter({ db, cache, startedAt, config }) {
  const router = express.Router();
  router.use(requireRole('admin'));

  // Статистика загрузки комнат — агрегирование через представление v_room_load
  router.get('/stats', (req, res) => {
    const rooms = db.prepare('SELECT * FROM v_room_load ORDER BY booked_minutes DESC').all()
      .map((r) => ({ roomId: r.room_id, roomName: r.room_name, bookings: r.bookings_count, bookedMinutes: r.booked_minutes }));
    const totals = db.prepare(`
      SELECT (SELECT COUNT(*) FROM users) AS users,
             (SELECT COUNT(*) FROM rooms WHERE is_active = 1) AS rooms,
             (SELECT COUNT(*) FROM bookings WHERE status = 'active') AS active_bookings,
             (SELECT COUNT(*) FROM bookings WHERE status = 'cancelled') AS cancelled_bookings`).get();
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
    const { n } = db.prepare('SELECT COUNT(*) AS n FROM audit_log').get();
    const events = db.prepare(`
      SELECT a.id, a.action, a.entity, a.entity_id, a.ip, a.created_at, u.email
      FROM audit_log a LEFT JOIN users u ON u.id = a.user_id
      ORDER BY a.id DESC LIMIT ? OFFSET ?`).all(limit, offset);
    res.json({ events, page: pageInfo(req, res, { limit, offset, total: n }) });
  });

  // Состояние БД для эксплуатации: версия схемы, объёмы таблиц, политика хранения
  router.get('/db', (req, res) => {
    const count = (t) => db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n; // имена таблиц — константы ниже
    const tables = ['users', 'rooms', 'equipment', 'room_equipment', 'bookings', 'booking_participants',
      'notifications', 'audit_log', 'idempotency_keys'];
    res.json({
      schemaVersion: schemaVersion(db),
      migrations: db.prepare('SELECT version, name, applied_at FROM schema_migrations ORDER BY version').all(),
      rows: Object.fromEntries(tables.map((t) => [t, count(t)])),
      retention: { auditDays: config.auditRetentionDays, readNotificationsDays: config.notificationRetentionDays },
    });
  });

  return router;
};
