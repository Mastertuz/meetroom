'use strict';

const express = require('express');
const {
  requireString, requireInt, optionalInt, requireBool, requireDateTime, requireDate,
} = require('../validation');
const { badRequest, notFound, AppError } = require('../errors');
const { requireAuth, requireRole } = require('../middleware');
const { transaction } = require('../db');
const { parsePage, pageInfo, parseSort, roomEtag } = require('../http');

const SORTABLE = { name: 'r.name', capacity: 'r.capacity', floor: 'r.floor', id: 'r.id' };
const EQUIPMENT_CODE_RE = /^[a-z][a-z0-9_]{1,29}$/;

module.exports = function roomsRouter({ db, prep, cache, audit }) {
  const router = express.Router();

  const stmt = {
    get: db.prepare('SELECT * FROM rooms WHERE id = ?'),
    schedule: db.prepare(`
      SELECT b.id, b.title, b.start_at, b.end_at, u.name AS user_name
      FROM bookings b JOIN users u ON u.id = b.user_id
      WHERE b.room_id = ? AND b.status = 'active' AND b.start_at >= ? AND b.start_at < ?
      ORDER BY b.start_at`),
    equipmentByCode: db.prepare('SELECT id, code FROM equipment'),
    roomEquipment: db.prepare(`
      SELECT e.code, e.name, re.quantity FROM room_equipment re JOIN equipment e ON e.id = re.equipment_id
      WHERE re.room_id = ? ORDER BY e.name`),
    clearEquipment: db.prepare('DELETE FROM room_equipment WHERE room_id = ?'),
    addEquipment: db.prepare('INSERT INTO room_equipment (room_id, equipment_id, quantity) VALUES (?, ?, ?)'),
    touch: db.prepare(`UPDATE rooms SET version = version + 1, updated_at = datetime('now', 'localtime') WHERE id = ?`),
  };

  /** Оборудование для набора комнат одним запросом (без N+1). */
  function equipmentFor(roomIds) {
    const map = new Map(roomIds.map((id) => [id, []]));
    if (roomIds.length === 0) return map;
    const rows = prep(`
      SELECT re.room_id, e.code, e.name, re.quantity
      FROM room_equipment re JOIN equipment e ON e.id = re.equipment_id
      WHERE re.room_id IN (${roomIds.map(() => '?').join(',')}) ORDER BY e.name`).all(...roomIds);
    for (const r of rows) map.get(r.room_id).push({ code: r.code, name: r.name, quantity: r.quantity });
    return map;
  }

  const toRoom = (r, equipment) => ({
    id: r.id, name: r.name, capacity: r.capacity, floor: r.floor, description: r.description,
    equipment,
    hasProjector: equipment.some((e) => e.code === 'projector'), // устаревшее поле, оставлено для совместимости с v1.0
    isActive: Boolean(r.is_active), version: r.version,
  });

  const loadRoom = (id) => {
    const row = stmt.get.get(id);
    return row ? toRoom(row, stmt.roomEquipment.all(id)) : null;
  };

  /** Разбирает ?equipment=projector,vc → массив кодов (комната должна иметь всё перечисленное). */
  function parseEquipmentFilter(query) {
    const codes = new Set();
    if (query.equipment) {
      for (const c of String(query.equipment).split(',').map((s) => s.trim()).filter(Boolean)) {
        if (!EQUIPMENT_CODE_RE.test(c)) throw badRequest(`Некорректный код оборудования «${c}»`);
        codes.add(c);
      }
    }
    if (query.projector === 'true') codes.add('projector'); // параметр v1.0
    if (codes.size > 10) throw badRequest('Не более 10 значений в параметре equipment');
    return [...codes].sort();
  }

  // Список комнат: фильтры, поиск, сортировка, пагинация. Без проверки занятости результат кэшируется.
  router.get('/', (req, res) => {
    const minCapacity = optionalInt(req.query.minCapacity, 'minCapacity', { min: 1, max: 500 }) ?? 1;
    const floor = optionalInt(req.query.floor, 'floor', { min: -5, max: 100 });
    const codes = parseEquipmentFilter(req.query);
    const q = req.query.q === undefined ? '' : requireString(String(req.query.q), 'q', { min: 0, max: 100 });
    const orderBy = parseSort(req.query.sort, SORTABLE, 'r.capacity ASC, r.name ASC');
    const { limit, offset } = parsePage(req.query);
    const { from, to } = req.query;

    const where = ['r.is_active = 1', 'r.capacity >= ?'];
    const params = [minCapacity];
    if (floor !== undefined) { where.push('r.floor = ?'); params.push(floor); }
    if (q) {
      // экранируем спецсимволы LIKE, иначе «%» и «_» в запросе работали бы как шаблоны
      where.push(`(ulower(r.name) LIKE ? ESCAPE '\\' OR ulower(r.description) LIKE ? ESCAPE '\\')`);
      const like = `%${q.toLowerCase().replace(/[\\%_]/g, '\\$&')}%`;
      params.push(like, like);
    }
    if (codes.length) {
      where.push(`(SELECT COUNT(*) FROM room_equipment re JOIN equipment e ON e.id = re.equipment_id
                   WHERE re.room_id = r.id AND e.code IN (${codes.map(() => '?').join(',')})) = ?`);
      params.push(...codes, codes.length);
    }
    let free = false;
    if (from || to) {
      const f = requireDateTime(from, 'from');
      const t = requireDateTime(to, 'to');
      if (t <= f) throw badRequest('«to» должно быть позже «from»');
      free = true;
      // свободные комнаты: нет активной брони, пересекающейся с [from, to)
      // «start_at >= начало дня from»: бронь не выходит за сутки, поэтому пересекающаяся не может начаться раньше;
      // без этой границы индекс просматривался от начала истории комнаты (ПР17)
      where.push(`NOT EXISTS (SELECT 1 FROM bookings b WHERE b.room_id = r.id AND b.status = 'active'
                              AND b.start_at >= ? AND b.start_at < ? AND b.end_at > ?)`);
      params.push(f.slice(0, 10), t, f);
    }

    const run = () => {
      const whereSql = where.join(' AND ');
      const { n } = prep(`SELECT COUNT(*) AS n FROM rooms r WHERE ${whereSql}`).get(...params);
      const rows = prep(`SELECT r.* FROM rooms r WHERE ${whereSql} ORDER BY ${orderBy} LIMIT ? OFFSET ?`)
        .all(...params, limit, offset);
      const eq = equipmentFor(rows.map((r) => r.id));
      return { total: n, rooms: rows.map((r) => toRoom(r, eq.get(r.id))) };
    };
    // поиск свободных не кэшируем: зависит от броней, которые меняются часто
    const result = free ? run() : cache.wrap(`rooms:list:${JSON.stringify([where, params, orderBy, limit, offset])}`, run);
    if (!free) res.set('Cache-Control', 'private, max-age=10');
    res.json({ rooms: result.rooms, page: pageInfo(req, res, { limit, offset, total: result.total }) });
  });

  router.get('/:id', (req, res) => {
    const id = requireInt(req.params.id, 'id', { min: 1 });
    const room = cache.wrap(`rooms:item:${id}`, () => loadRoom(id));
    if (!room || !room.isActive) throw notFound('Комната не найдена');
    res.set('ETag', roomEtag(room)); // повторный GET с If-None-Match получит 304 без тела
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
    if (has('description')) out.description = requireString(body.description, 'description', { min: 0, max: 500 });
    return out;
  };

  /** Проверяет список оборудования [{code, quantity}] и возвращает пары [equipmentId, quantity]. */
  function parseEquipmentItems(items) {
    if (!Array.isArray(items) || items.length > 20) throw badRequest('Поле «equipment» должно быть массивом (до 20 элементов)');
    const byCode = new Map(stmt.equipmentByCode.all().map((e) => [e.code, e.id]));
    const seen = new Set();
    return items.map((it) => {
      const code = requireString(it?.code, 'equipment.code', { min: 2, max: 30 });
      if (!byCode.has(code)) throw badRequest(`Неизвестное оборудование «${code}»`);
      if (seen.has(code)) throw badRequest(`Оборудование «${code}» указано дважды`);
      seen.add(code);
      return [byCode.get(code), it.quantity === undefined ? 1 : requireInt(it.quantity, 'equipment.quantity', { min: 1, max: 100 })];
    });
  }

  router.post('/', requireRole('admin'), (req, res) => {
    const r = parseRoom(req.body, false);
    let items = req.body.equipment === undefined ? [] : parseEquipmentItems(req.body.equipment);
    if (req.body.hasProjector !== undefined && req.body.equipment === undefined) {
      // совместимость с v1.0: hasProjector=true → оборудование «проектор»
      if (requireBool(req.body.hasProjector, 'hasProjector')) {
        items = parseEquipmentItems([{ code: 'projector' }]);
      }
    }
    const id = transaction(db, () => {
      const { lastInsertRowid } = db.prepare(
        'INSERT INTO rooms (name, capacity, floor, has_projector, description) VALUES (?, ?, ?, 0, ?)'
      ).run(r.name, r.capacity, r.floor, r.description ?? '');
      for (const [eqId, qty] of items) stmt.addEquipment.run(lastInsertRowid, eqId, qty);
      return Number(lastInsertRowid);
    });
    cache.invalidate('rooms:');
    cache.invalidate('equipment:'); // roomsCount в справочнике зависит от комнат и их оборудования
    audit(req.user.id, 'room_create', 'room', id, req.ip);
    const room = loadRoom(id);
    res.status(201).set('Location', `/api/v1/rooms/${id}`).set('ETag', roomEtag(room)).json({ room });
  });

  router.patch('/:id', requireRole('admin'), (req, res) => {
    const id = requireInt(req.params.id, 'id', { min: 1 });
    const current = loadRoom(id);
    if (!current) throw notFound('Комната не найдена');
    // оптимистическая блокировка: If-Match защищает от «потерянного обновления» при одновременной правке двумя админами
    const ifMatch = req.get('If-Match');
    if (ifMatch && ifMatch !== roomEtag(current)) {
      throw new AppError(412, 'PRECONDITION_FAILED', 'Комната была изменена другим пользователем, обновите данные', { currentEtag: roomEtag(current) });
    }
    const r = parseRoom(req.body, true);
    const cols = Object.keys(r);
    if (cols.length === 0) throw badRequest('Нет полей для обновления');
    // имена колонок берутся только из белого списка parseRoom, значения — через параметры
    db.prepare(`UPDATE rooms SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`)
      .run(...cols.map((c) => r[c]), id);
    cache.invalidate('rooms:');
    cache.invalidate('equipment:'); // roomsCount в справочнике зависит от комнат и их оборудования
    audit(req.user.id, 'room_update', 'room', id, req.ip);
    const room = loadRoom(id);
    res.set('ETag', roomEtag(room)).json({ room });
  });

  // Полная замена набора оборудования комнаты (идемпотентно, PUT)
  router.put('/:id/equipment', requireRole('admin'), (req, res) => {
    const id = requireInt(req.params.id, 'id', { min: 1 });
    if (!loadRoom(id)) throw notFound('Комната не найдена');
    const items = parseEquipmentItems(req.body?.equipment);
    transaction(db, () => {
      stmt.clearEquipment.run(id);
      for (const [eqId, qty] of items) stmt.addEquipment.run(id, eqId, qty);
      stmt.touch.run(id);
    });
    cache.invalidate('rooms:');
    cache.invalidate('equipment:'); // roomsCount в справочнике зависит от комнат и их оборудования
    audit(req.user.id, 'room_equipment_set', 'room', id, req.ip);
    const room = loadRoom(id);
    res.set('ETag', roomEtag(room)).json({ room });
  });

  // Мягкое удаление: история броней сохраняется
  router.delete('/:id', requireRole('admin'), (req, res) => {
    const id = requireInt(req.params.id, 'id', { min: 1 });
    const { changes } = db.prepare('UPDATE rooms SET is_active = 0 WHERE id = ? AND is_active = 1').run(id);
    if (!changes) throw notFound('Комната не найдена');
    cache.invalidate('rooms:');
    cache.invalidate('equipment:'); // roomsCount в справочнике зависит от комнат и их оборудования
    audit(req.user.id, 'room_delete', 'room', id, req.ip);
    res.status(204).end();
  });

  return router;
};
