'use strict';

const express = require('express');
const {
  requireString, requireInt, optionalInt, requireBool, requireDateTime, requireDate,
} = require('../validation');
const { badRequest, notFound } = require('../errors');
const { requireAuth, requireRole } = require('../middleware');

const toRoom = (r) => r && ({
  id: r.id, name: r.name, capacity: r.capacity, floor: r.floor,
  hasProjector: Boolean(r.has_projector), description: r.description, isActive: Boolean(r.is_active),
});

module.exports = function roomsRouter({ db, cache, audit }) {
  const router = express.Router();

  const stmt = {
    list: db.prepare(`
      SELECT * FROM rooms
      WHERE is_active = 1 AND capacity >= ? AND (? = 0 OR has_projector = 1)
      ORDER BY capacity, name`),
    // свободные комнаты: нет активной брони, пересекающейся с [from, to)
    listFree: db.prepare(`
      SELECT r.* FROM rooms r
      WHERE r.is_active = 1 AND r.capacity >= ? AND (? = 0 OR r.has_projector = 1)
        AND NOT EXISTS (
          SELECT 1 FROM bookings b
          WHERE b.room_id = r.id AND b.status = 'active' AND b.start_at < ? AND b.end_at > ?)
      ORDER BY r.capacity, r.name`),
    get: db.prepare('SELECT * FROM rooms WHERE id = ?'),
    schedule: db.prepare(`
      SELECT b.id, b.title, b.start_at, b.end_at, u.name AS user_name
      FROM bookings b JOIN users u ON u.id = b.user_id
      WHERE b.room_id = ? AND b.status = 'active' AND b.start_at >= ? AND b.start_at < ?
      ORDER BY b.start_at`),
  };

  // Список комнат (с фильтрами). Результат кэшируется — список меняется редко.
  router.get('/', (req, res) => {
    const minCapacity = optionalInt(req.query.minCapacity, 'minCapacity', { min: 1, max: 500 }) ?? 1;
    const projector = req.query.projector === 'true' ? 1 : 0;
    const { from, to } = req.query;

    if (from || to) {
      const f = requireDateTime(from, 'from');
      const t = requireDateTime(to, 'to');
      if (t <= f) throw badRequest('«to» должно быть позже «from»');
      // поиск свободных комнат не кэшируем: зависит от броней, которые меняются часто
      return res.json({ rooms: stmt.listFree.all(minCapacity, projector, t, f).map(toRoom) });
    }
    const rooms = cache.wrap(`rooms:list:${minCapacity}:${projector}`,
      () => stmt.list.all(minCapacity, projector).map(toRoom));
    res.set('Cache-Control', 'private, max-age=10');
    res.json({ rooms });
  });

  router.get('/:id', (req, res) => {
    const id = requireInt(req.params.id, 'id', { min: 1 });
    const room = cache.wrap(`rooms:item:${id}`, () => toRoom(stmt.get.get(id)) || null);
    if (!room || !room.isActive) throw notFound('Комната не найдена');
    res.json({ room });
  });

  // Расписание комнаты на день — кэшируется, сбрасывается при создании/отмене брони.
  router.get('/:id/schedule', requireAuth, (req, res) => {
    const id = requireInt(req.params.id, 'id', { min: 1 });
    const date = requireDate(req.query.date, 'date');
    if (!stmt.get.get(id)) throw notFound('Комната не найдена');
    const bookings = cache.wrap(`schedule:${id}:${date}`, () =>
      stmt.schedule.all(id, `${date} 00:00`, `${date} 24:00`).map((b) => ({
        id: b.id, title: b.title, start: b.start_at, end: b.end_at, userName: b.user_name,
      })));
    res.json({ roomId: id, date, bookings });
  });

  // ---- Администрирование комнат ----
  const parseRoom = (body, partial) => {
    const out = {};
    const has = (k) => body && Object.prototype.hasOwnProperty.call(body, k);
    if (!partial || has('name')) out.name = requireString(body?.name, 'name', { min: 2, max: 100 });
    if (!partial || has('capacity')) out.capacity = requireInt(body?.capacity, 'capacity', { min: 1, max: 500 });
    if (!partial || has('floor')) out.floor = requireInt(body?.floor, 'floor', { min: -5, max: 100 });
    if (has('hasProjector')) out.has_projector = requireBool(body.hasProjector, 'hasProjector') ? 1 : 0;
    if (has('description')) out.description = requireString(body.description, 'description', { min: 0, max: 500 });
    return out;
  };

  router.post('/', requireRole('admin'), (req, res) => {
    const r = parseRoom(req.body, false);
    const { lastInsertRowid } = db.prepare(
      'INSERT INTO rooms (name, capacity, floor, has_projector, description) VALUES (?, ?, ?, ?, ?)'
    ).run(r.name, r.capacity, r.floor, r.has_projector ?? 0, r.description ?? '');
    cache.invalidate('rooms:');
    audit(req.user.id, 'room_create', 'room', Number(lastInsertRowid), req.ip);
    res.status(201).json({ room: toRoom(stmt.get.get(lastInsertRowid)) });
  });

  router.patch('/:id', requireRole('admin'), (req, res) => {
    const id = requireInt(req.params.id, 'id', { min: 1 });
    if (!stmt.get.get(id)) throw notFound('Комната не найдена');
    const r = parseRoom(req.body, true);
    const cols = Object.keys(r);
    if (cols.length === 0) throw badRequest('Нет полей для обновления');
    // имена колонок берутся только из белого списка parseRoom, значения — через параметры
    db.prepare(`UPDATE rooms SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`)
      .run(...cols.map((c) => r[c]), id);
    cache.invalidate('rooms:');
    audit(req.user.id, 'room_update', 'room', id, req.ip);
    res.json({ room: toRoom(stmt.get.get(id)) });
  });

  // Мягкое удаление: история броней сохраняется
  router.delete('/:id', requireRole('admin'), (req, res) => {
    const id = requireInt(req.params.id, 'id', { min: 1 });
    const { changes } = db.prepare('UPDATE rooms SET is_active = 0 WHERE id = ? AND is_active = 1').run(id);
    if (!changes) throw notFound('Комната не найдена');
    cache.invalidate('rooms:');
    audit(req.user.id, 'room_delete', 'room', id, req.ip);
    res.status(204).end();
  });

  return router;
};
