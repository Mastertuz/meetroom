'use strict';

const express = require('express');
const { requireRole } = require('../middleware');
const { optionalInt } = require('../validation');

module.exports = function adminRouter({ db, cache, startedAt }) {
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

  // Журнал аудита (последние события)
  router.get('/audit', (req, res) => {
    const limit = optionalInt(req.query.limit, 'limit', { min: 1, max: 500 }) ?? 100;
    const events = db.prepare(`
      SELECT a.id, a.action, a.entity, a.entity_id, a.ip, a.created_at, u.email
      FROM audit_log a LEFT JOIN users u ON u.id = a.user_id
      ORDER BY a.id DESC LIMIT ?`).all(limit);
    res.json({ events });
  });

  return router;
};
