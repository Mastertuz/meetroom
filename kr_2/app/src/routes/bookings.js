'use strict';

const express = require('express');
const { requireString, requireInt, requireDateTime } = require('../validation');
const { notFound, forbidden, conflict, badRequest } = require('../errors');
const { requireAuth } = require('../middleware');
const { transaction } = require('../db');
const { formatLocal } = require('../time');
const { parsePage, pageInfo, idempotency } = require('../http');
const { createNotifier, describe } = require('../services/notify');
const { RULES, validateInterval, canCancel, canModify, validateCapacity } = require('../services/bookingRules');

module.exports = function bookingsRouter({ db, prep, cache, audit, clock }) {
  const router = express.Router();
  router.use(requireAuth);
  const notify = createNotifier(db);

  const stmt = {
    get: db.prepare('SELECT b.*, r.name AS room_name, r.capacity AS room_capacity, u.name AS organizer_name FROM bookings b JOIN rooms r ON r.id = b.room_id JOIN users u ON u.id = b.user_id WHERE b.id = ?'),
    participants: db.prepare('SELECT u.id, u.name FROM booking_participants p JOIN users u ON u.id = p.user_id WHERE p.booking_id = ? ORDER BY u.name'),
    isParticipant: db.prepare('SELECT 1 FROM booking_participants WHERE booking_id = ? AND user_id = ?'),
    activeRoom: db.prepare('SELECT id, name, capacity FROM rooms WHERE id = ? AND is_active = 1'),
    countFuture: db.prepare(`SELECT COUNT(*) AS n FROM bookings WHERE user_id = ? AND status = 'active' AND start_at > ?`),
    // «start_at >= начало дня» (бронь не выходит за сутки — CHECK в схеме) ограничивает просмотр индекса одним днём,
    // а не всей историей комнаты (миграция 007, ПР17)
    overlap: db.prepare(`
      SELECT id, start_at, end_at FROM bookings
      WHERE room_id = ? AND status = 'active' AND id <> ? AND start_at >= ? AND start_at < ? AND end_at > ? LIMIT 1`),
    insert: db.prepare('INSERT INTO bookings (room_id, user_id, title, start_at, end_at) VALUES (?, ?, ?, ?, ?)'),
    update: db.prepare('UPDATE bookings SET room_id = ?, title = ?, start_at = ?, end_at = ? WHERE id = ?'),
    cancel: db.prepare(`UPDATE bookings SET status = 'cancelled' WHERE id = ? AND status = 'active'`),
    clearParticipants: db.prepare('DELETE FROM booking_participants WHERE booking_id = ?'),
    addParticipant: db.prepare('INSERT INTO booking_participants (booking_id, user_id) VALUES (?, ?)'),
    existingUsers: (ids) => prep(`SELECT id FROM users WHERE id IN (${ids.map(() => '?').join(',')})`).all(...ids),
  };

  const toBooking = (b, { withParticipants = true, viewerId } = {}) => ({
    id: b.id, roomId: b.room_id, roomName: b.room_name, title: b.title,
    start: b.start_at, end: b.end_at, status: b.status, createdAt: b.created_at,
    ...(b.organizer_name && { organizer: { id: b.user_id, name: b.organizer_name } }),
    ...(withParticipants && { participants: stmt.participants.all(b.id) }),
    ...(viewerId !== undefined && { isOrganizer: b.user_id === viewerId }),
  });

  /** Организатор, участник или администратор. */
  const canView = (b, user) => b.user_id === user.id || user.role === 'admin' || Boolean(stmt.isParticipant.get(b.id, user.id));

  /** Проверяет список приглашённых: уникальные существующие пользователи, кроме организатора. */
  function parseParticipants(value, organizerId) {
    if (value === undefined) return undefined;
    if (!Array.isArray(value) || value.length > RULES.MAX_PARTICIPANTS) {
      throw badRequest(`«participantIds» — массив не более ${RULES.MAX_PARTICIPANTS} элементов`);
    }
    const ids = value.map((v) => requireInt(v, 'participantIds[]', { min: 1 }));
    if (new Set(ids).size !== ids.length) throw badRequest('В «participantIds» есть повторяющиеся пользователи');
    if (ids.includes(organizerId)) throw badRequest('Организатор не указывается среди участников');
    if (ids.length && stmt.existingUsers(ids).length !== ids.length) throw badRequest('Среди участников есть несуществующие пользователи');
    return ids;
  }

  const setParticipants = (bookingId, ids) => {
    stmt.clearParticipants.run(bookingId);
    for (const id of ids) stmt.addParticipant.run(bookingId, id);
  };

  const invalidateSchedule = (roomId, date) => cache.invalidate(`schedule:${roomId}:${date}`);

  // Мои бронирования как организатора (по умолчанию — предстоящие и текущие)
  router.get('/my', (req, res) => {
    const all = req.query.all === 'true';
    const { limit, offset } = parsePage(req.query, { defaultLimit: 50 });
    // «Предстоящие»: бронь целиком в одном дне, поэтому end_at > сейчас означает start_at >= сегодняшняя дата;
    // нижняя граница ограничивает просмотр индекса (user_id, start_at) предстоящими бронями вместо всей истории.
    const now = formatLocal(clock());
    const where = `b.user_id = ? ${all ? '' : `AND b.status = 'active' AND b.start_at >= ? AND b.end_at > ?`}`;
    const params = all ? [req.user.id] : [req.user.id, now.slice(0, 10), now];
    const { n } = prep(`SELECT COUNT(*) AS n FROM bookings b WHERE ${where}`).get(...params);
    const rows = prep(`
      SELECT b.*, r.name AS room_name FROM bookings b JOIN rooms r ON r.id = b.room_id
      WHERE ${where} ORDER BY b.start_at LIMIT ? OFFSET ?`).all(...params, limit, offset);
    res.json({
      bookings: rows.map((b) => toBooking(b, { withParticipants: false })),
      page: pageInfo(req, res, { limit, offset, total: n }),
    });
  });

  // Встречи, на которые меня пригласили (предстоящие)
  router.get('/invitations', (req, res) => {
    const { limit, offset } = parsePage(req.query, { defaultLimit: 50 });
    const now = formatLocal(clock());
    // CROSS JOIN фиксирует порядок: сначала предстоящие брони (индекс idx_bookings_start_active), затем проверка
    // участия по (user_id, booking_id). Так просматриваются только будущие брони, а не вся история участий пользователя.
    const base = `FROM bookings b CROSS JOIN booking_participants p ON p.booking_id = b.id JOIN rooms r ON r.id = b.room_id
                  JOIN users u ON u.id = b.user_id WHERE p.user_id = ? AND b.status = 'active' AND b.start_at >= ? AND b.end_at > ?`;
    const day = now.slice(0, 10);
    const { n } = prep(`SELECT COUNT(*) AS n ${base}`).get(req.user.id, day, now);
    const rows = prep(`SELECT b.*, r.name AS room_name, u.name AS organizer_name ${base} ORDER BY b.start_at LIMIT ? OFFSET ?`)
      .all(req.user.id, day, now, limit, offset);
    res.json({
      bookings: rows.map((b) => toBooking(b, { withParticipants: false })),
      page: pageInfo(req, res, { limit, offset, total: n }),
    });
  });

  router.get('/:id', (req, res) => {
    const id = requireInt(req.params.id, 'id', { min: 1 });
    const b = stmt.get.get(id);
    if (!b) throw notFound('Бронь не найдена');
    if (!canView(b, req.user)) throw forbidden();
    res.json({ booking: toBooking(b, { viewerId: req.user.id }) });
  });

  // Создание брони: все проверки, вставка, участники и уведомления — в одной транзакции
  // (нет гонки «проверил → вставил», нет уведомления без брони). Поддерживает Idempotency-Key.
  router.post('/', idempotency(db), (req, res) => {
    const roomId = requireInt(req.body?.roomId, 'roomId', { min: 1 });
    const title = requireString(req.body?.title, 'title', { min: 1, max: 200 });
    const start = requireDateTime(req.body?.start, 'start');
    const end = requireDateTime(req.body?.end, 'end');
    const participantIds = parseParticipants(req.body?.participantIds, req.user.id) ?? [];
    const now = clock();
    validateInterval(start, end, now);

    const booking = transaction(db, () => {
      const room = stmt.activeRoom.get(roomId);
      if (!room) throw notFound('Комната не найдена');
      validateCapacity(room, participantIds.length);
      const { n } = stmt.countFuture.get(req.user.id, formatLocal(now));
      if (n >= RULES.MAX_ACTIVE_PER_USER) {
        throw badRequest(`Нельзя иметь больше ${RULES.MAX_ACTIVE_PER_USER} предстоящих бронирований`);
      }
      const clash = stmt.overlap.get(roomId, 0, start.slice(0, 10), end, start);
      if (clash) {
        throw conflict('BOOKING_OVERLAP',
          `Комната занята с ${clash.start_at.slice(11)} до ${clash.end_at.slice(11)}`);
      }
      const { lastInsertRowid } = stmt.insert.run(roomId, req.user.id, title, start, end);
      const id = Number(lastInsertRowid);
      setParticipants(id, participantIds);
      const created = stmt.get.get(id);
      notify(participantIds, id, 'booking_invited', `${req.user.name} приглашает на встречу ${describe(created, room.name)}`);
      return created;
    });

    invalidateSchedule(roomId, start.slice(0, 10));
    audit(req.user.id, 'booking_create', 'booking', booking.id, req.ip);
    res.status(201).set('Location', `/api/v1/bookings/${booking.id}`)
      .json({ booking: toBooking(booking, { viewerId: req.user.id }) });
  });

  // Частичное изменение: перенос по времени/комнате, тема, список участников
  router.patch('/:id', (req, res) => {
    const id = requireInt(req.params.id, 'id', { min: 1 });
    const current = stmt.get.get(id);
    if (!current) throw notFound('Бронь не найдена');
    const check = canModify(current, req.user, clock());
    if (!check.ok) {
      if (current.user_id !== req.user.id && req.user.role !== 'admin') throw forbidden(check.reason);
      throw badRequest(check.reason);
    }
    const body = req.body || {};
    const has = (k) => Object.prototype.hasOwnProperty.call(body, k);
    if (!['roomId', 'title', 'start', 'end', 'participantIds'].some(has)) throw badRequest('Нет полей для обновления');

    const roomId = has('roomId') ? requireInt(body.roomId, 'roomId', { min: 1 }) : current.room_id;
    const title = has('title') ? requireString(body.title, 'title', { min: 1, max: 200 }) : current.title;
    const start = has('start') ? requireDateTime(body.start, 'start') : current.start_at;
    const end = has('end') ? requireDateTime(body.end, 'end') : current.end_at;
    const participantIds = parseParticipants(body.participantIds, current.user_id);
    const moved = roomId !== current.room_id || start !== current.start_at || end !== current.end_at;
    if (moved) validateInterval(start, end, clock());

    const updated = transaction(db, () => {
      const room = stmt.activeRoom.get(roomId);
      if (!room) throw notFound('Комната не найдена');
      const finalIds = participantIds ?? stmt.participants.all(id).map((p) => p.id);
      validateCapacity(room, finalIds.length);
      const clash = stmt.overlap.get(roomId, id, start.slice(0, 10), end, start); // свою же бронь не считаем конфликтом
      if (clash) throw conflict('BOOKING_OVERLAP', `Комната занята с ${clash.start_at.slice(11)} до ${clash.end_at.slice(11)}`);
      stmt.update.run(roomId, title, start, end, id);
      if (participantIds) {
        const before = new Set(stmt.participants.all(id).map((p) => p.id));
        setParticipants(id, participantIds);
        const fresh = stmt.get.get(id);
        notify(participantIds.filter((u) => !before.has(u)), id, 'booking_invited',
          `${req.user.name} приглашает на встречу ${describe(fresh, room.name)}`);
      }
      const after = stmt.get.get(id);
      if (moved) {
        const recipients = stmt.participants.all(id).map((p) => p.id);
        notify(recipients, id, 'booking_rescheduled', `Встреча перенесена: ${describe(after, room.name)}`);
      }
      return after;
    });

    invalidateSchedule(current.room_id, current.start_at.slice(0, 10));
    invalidateSchedule(roomId, start.slice(0, 10));
    audit(req.user.id, 'booking_update', 'booking', id, req.ip);
    res.json({ booking: toBooking(updated, { viewerId: req.user.id }) });
  });

  // Отмена брони (логическое удаление — статус cancelled), участники получают уведомление
  router.delete('/:id', (req, res) => {
    const id = requireInt(req.params.id, 'id', { min: 1 });
    const b = stmt.get.get(id);
    if (!b) throw notFound('Бронь не найдена');
    const check = canCancel(b, req.user, clock());
    if (!check.ok) {
      if (b.user_id !== req.user.id && req.user.role !== 'admin') throw forbidden(check.reason);
      throw badRequest(check.reason);
    }
    transaction(db, () => {
      stmt.cancel.run(id);
      notify(stmt.participants.all(id).map((p) => p.id), id, 'booking_cancelled', `Встреча отменена: ${describe(b, b.room_name)}`);
    });
    invalidateSchedule(b.room_id, b.start_at.slice(0, 10));
    audit(req.user.id, 'booking_cancel', 'booking', id, req.ip);
    res.status(204).end();
  });

  return router;
};
