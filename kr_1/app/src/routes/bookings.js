'use strict';

const express = require('express');
const { requireString, requireInt, requireDateTime } = require('../validation');
const { notFound, forbidden, conflict, badRequest } = require('../errors');
const { requireAuth } = require('../middleware');
const { transaction } = require('../db');
const { formatLocal } = require('../time');
const { RULES, validateInterval, canCancel } = require('../services/bookingRules');

const toBooking = (b) => ({
  id: b.id, roomId: b.room_id, roomName: b.room_name, title: b.title,
  start: b.start_at, end: b.end_at, status: b.status, createdAt: b.created_at,
});

module.exports = function bookingsRouter({ db, cache, audit, clock }) {
  const router = express.Router();
  router.use(requireAuth);

  const stmt = {
    my: db.prepare(`
      SELECT b.*, r.name AS room_name FROM bookings b JOIN rooms r ON r.id = b.room_id
      WHERE b.user_id = ? AND (? = 1 OR (b.status = 'active' AND b.end_at > ?))
      ORDER BY b.start_at`),
    get: db.prepare('SELECT b.*, r.name AS room_name FROM bookings b JOIN rooms r ON r.id = b.room_id WHERE b.id = ?'),
    activeRoom: db.prepare('SELECT id FROM rooms WHERE id = ? AND is_active = 1'),
    countFuture: db.prepare(`SELECT COUNT(*) AS n FROM bookings WHERE user_id = ? AND status = 'active' AND start_at > ?`),
    overlap: db.prepare(`
      SELECT id, start_at, end_at FROM bookings
      WHERE room_id = ? AND status = 'active' AND start_at < ? AND end_at > ? LIMIT 1`),
    insert: db.prepare('INSERT INTO bookings (room_id, user_id, title, start_at, end_at) VALUES (?, ?, ?, ?, ?)'),
    cancel: db.prepare(`UPDATE bookings SET status = 'cancelled' WHERE id = ? AND status = 'active'`),
  };

  // Мои бронирования (по умолчанию — только предстоящие и текущие)
  router.get('/my', (req, res) => {
    const all = req.query.all === 'true' ? 1 : 0;
    const rows = stmt.my.all(req.user.id, all, formatLocal(clock()));
    res.json({ bookings: rows.map(toBooking) });
  });

  router.get('/:id', (req, res) => {
    const id = requireInt(req.params.id, 'id', { min: 1 });
    const b = stmt.get.get(id);
    if (!b) throw notFound('Бронь не найдена');
    if (b.user_id !== req.user.id && req.user.role !== 'admin') throw forbidden();
    res.json({ booking: toBooking(b) });
  });

  // Создание брони: все проверки и вставка — в одной транзакции (нет гонки «проверил → вставил»)
  router.post('/', (req, res) => {
    const roomId = requireInt(req.body?.roomId, 'roomId', { min: 1 });
    const title = requireString(req.body?.title, 'title', { min: 1, max: 200 });
    const start = requireDateTime(req.body?.start, 'start');
    const end = requireDateTime(req.body?.end, 'end');
    const now = clock();
    validateInterval(start, end, now);

    const booking = transaction(db, () => {
      if (!stmt.activeRoom.get(roomId)) throw notFound('Комната не найдена');
      const { n } = stmt.countFuture.get(req.user.id, formatLocal(now));
      if (n >= RULES.MAX_ACTIVE_PER_USER) {
        throw badRequest(`Нельзя иметь больше ${RULES.MAX_ACTIVE_PER_USER} предстоящих бронирований`);
      }
      const clash = stmt.overlap.get(roomId, end, start);
      if (clash) {
        throw conflict('BOOKING_OVERLAP',
          `Комната занята с ${clash.start_at.slice(11)} до ${clash.end_at.slice(11)}`);
      }
      const { lastInsertRowid } = stmt.insert.run(roomId, req.user.id, title, start, end);
      return stmt.get.get(lastInsertRowid);
    });

    cache.invalidate(`schedule:${roomId}:${start.slice(0, 10)}`);
    audit(req.user.id, 'booking_create', 'booking', booking.id, req.ip);
    res.status(201).json({ booking: toBooking(booking) });
  });

  // Отмена брони (логическое удаление — статус cancelled)
  router.delete('/:id', (req, res) => {
    const id = requireInt(req.params.id, 'id', { min: 1 });
    const b = stmt.get.get(id);
    if (!b) throw notFound('Бронь не найдена');
    const check = canCancel(b, req.user, clock());
    if (!check.ok) {
      if (b.user_id !== req.user.id && req.user.role !== 'admin') throw forbidden(check.reason);
      throw badRequest(check.reason);
    }
    stmt.cancel.run(id);
    cache.invalidate(`schedule:${b.room_id}:${b.start_at.slice(0, 10)}`);
    audit(req.user.id, 'booking_cancel', 'booking', id, req.ip);
    res.status(204).end();
  });

  return router;
};
