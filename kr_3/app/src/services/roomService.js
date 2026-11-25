'use strict';

const { badRequest, notFound, AppError } = require('../errors');
const { roomEtag } = require('../security/etag');

const EQUIPMENT_CODE_RE = /^[a-z][a-z0-9_]{1,29}$/;

function createRoomService({ repos, cache, events }) {
  const { rooms, equipment, bookings } = repos;

  const view = (r, items) => ({
    id: r.id, name: r.name, capacity: r.capacity, floor: r.floor, description: r.description,
    equipment: items,
    hasProjector: items.some((e) => e.code === 'projector'), // устаревшее поле, оставлено для совместимости с v1.0
    isActive: Boolean(r.is_active), version: r.version,
  });
  const load = (id) => {
    const row = rooms.row(id);
    return row ? view(row, rooms.equipmentOf(id)) : null;
  };

  /** Список комнат. Без проверки занятости результат кэшируется; поиск свободных — нет: зависит от часто меняющихся броней. */
  function search(filter, orderBy, limit, offset) {
    const run = () => {
      const { total, rows } = rooms.search(filter, orderBy, limit, offset);
      const eq = rooms.equipmentFor(rows.map((r) => r.id));
      return { total, rooms: rows.map((r) => view(r, eq.get(r.id))) };
    };
    return filter.from ? run() : cache.wrap(`rooms:list:${JSON.stringify([filter, orderBy, limit, offset])}`, run);
  }

  function get(id) {
    const room = cache.wrap(`rooms:item:${id}`, () => load(id));
    if (!room || !room.isActive) throw notFound('Комната не найдена');
    return room;
  }

  // Расписание на день кэшируется, сбрасывается подписчиком при создании, переносе и отмене брони
  function schedule(id, date) {
    if (!rooms.row(id)) throw notFound('Комната не найдена');
    return cache.wrap(`schedule:${id}:${date}`, () => bookings.schedule(id, date).map((b) => ({
      id: b.id, title: b.title, start: b.start_at, end: b.end_at, userName: b.user_name,
    })));
  }

  /** [{ code, quantity }] → [[equipmentId, quantity]] с проверкой по справочнику. */
  function resolveEquipment(items) {
    const byCode = equipment.idsByCode();
    const seen = new Set();
    return items.map(({ code, quantity }) => {
      if (!byCode.has(code)) throw badRequest(`Неизвестное оборудование «${code}»`);
      if (seen.has(code)) throw badRequest(`Оборудование «${code}» указано дважды`);
      seen.add(code);
      return [byCode.get(code), quantity];
    });
  }

  function create(actor, fields, items) {
    const links = resolveEquipment(items);
    const id = repos.transaction(() => {
      const roomId = rooms.insert(fields);
      rooms.setEquipment(roomId, links);
      return roomId;
    });
    events.emit('room.created', { actor, entityId: id });
    return load(id);
  }

  function update(actor, id, fields, ifMatch) {
    const current = load(id);
    if (!current) throw notFound('Комната не найдена');
    // оптимистическая блокировка: If-Match защищает от «потерянного обновления» при одновременной правке двумя админами
    if (ifMatch && ifMatch !== roomEtag(current)) {
      throw new AppError(412, 'PRECONDITION_FAILED', 'Комната была изменена другим пользователем, обновите данные', { currentEtag: roomEtag(current) });
    }
    if (Object.keys(fields).length === 0) throw badRequest('Нет полей для обновления');
    rooms.update(id, fields);
    events.emit('room.updated', { actor, entityId: id });
    return load(id);
  }

  function setEquipment(actor, id, items) {
    if (!rooms.row(id)) throw notFound('Комната не найдена');
    const links = resolveEquipment(items);
    repos.transaction(() => {
      rooms.setEquipment(id, links);
      rooms.touch(id);
    });
    events.emit('room.equipment_set', { actor, entityId: id });
    return load(id);
  }

  // Мягкое удаление: история броней сохраняется
  function remove(actor, id) {
    if (!rooms.deactivate(id)) throw notFound('Комната не найдена');
    events.emit('room.deleted', { actor, entityId: id });
  }

  const listEquipment = () => cache.wrap('equipment:list', () => equipment.list());
  function addEquipment(actor, code, name) {
    const id = equipment.insert(code, name);
    events.emit('equipment.created', { actor, entityId: id });
    return { id, code, name, roomsCount: 0 };
  }
  function removeEquipment(actor, id) {
    if (!equipment.remove(id)) throw notFound('Оборудование не найдено');
    events.emit('equipment.deleted', { actor, entityId: id });
  }

  return { search, get, schedule, create, update, setEquipment, remove, listEquipment, addEquipment, removeEquipment };
}

module.exports = { createRoomService, EQUIPMENT_CODE_RE };
