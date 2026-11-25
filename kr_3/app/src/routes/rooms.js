'use strict';

const express = require('express');
const { requireString, requireInt, optionalInt, requireBool, requireDateTime, requireDate } = require('../validation');
const { badRequest } = require('../errors');
const { requireAuth, requirePermission } = require('../middleware');
const { parsePage, pageInfo, parseSort, roomEtag } = require('../http');
const { EQUIPMENT_CODE_RE } = require('../services/roomService');

const SORTABLE = { name: 'r.name', capacity: 'r.capacity', floor: 'r.floor', id: 'r.id' };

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

function parseFilter(query) {
  const filter = {
    minCapacity: optionalInt(query.minCapacity, 'minCapacity', { min: 1, max: 500 }) ?? 1,
    floor: optionalInt(query.floor, 'floor', { min: -5, max: 100 }),
    codes: parseEquipmentFilter(query),
    q: query.q === undefined ? '' : requireString(String(query.q), 'q', { min: 0, max: 100 }),
  };
  if (query.from || query.to) {
    filter.from = requireDateTime(query.from, 'from');
    filter.to = requireDateTime(query.to, 'to');
    if (filter.to <= filter.from) throw badRequest('«to» должно быть позже «from»');
  }
  return filter;
}

function parseRoom(body, partial) {
  const out = {};
  const has = (k) => body && Object.prototype.hasOwnProperty.call(body, k);
  if (!partial || has('name')) out.name = requireString(body?.name, 'name', { min: 2, max: 100 });
  if (!partial || has('capacity')) out.capacity = requireInt(body?.capacity, 'capacity', { min: 1, max: 500 });
  if (!partial || has('floor')) out.floor = requireInt(body?.floor, 'floor', { min: -5, max: 100 });
  if (has('description')) out.description = requireString(body.description, 'description', { min: 0, max: 500 });
  return out;
}

function parseEquipmentItems(items) {
  if (!Array.isArray(items) || items.length > 20) throw badRequest('Поле «equipment» должно быть массивом (до 20 элементов)');
  return items.map((it) => ({
    code: requireString(it?.code, 'equipment.code', { min: 2, max: 30 }),
    quantity: it.quantity === undefined ? 1 : requireInt(it.quantity, 'equipment.quantity', { min: 1, max: 100 }),
  }));
}

module.exports = function roomsRouter({ services, events }) {
  const router = express.Router();
  const { rooms } = services;
  const write = requirePermission('rooms:write');
  const id = (req) => requireInt(req.params.id, 'id', { min: 1 });
  const send = (res, room) => res.set('ETag', roomEtag(room)).json({ room });

  router.get('/', (req, res) => {
    const filter = parseFilter(req.query);
    const orderBy = parseSort(req.query.sort, SORTABLE, 'r.capacity ASC, r.name ASC');
    const { limit, offset } = parsePage(req.query);
    const found = rooms.search(filter, orderBy, limit, offset);
    if (req.actor.user && offset === 0) events.emit('rooms.search', { actor: req.actor });
    if (!filter.from) res.set('Cache-Control', 'private, max-age=10');
    res.json({ rooms: found.rooms, page: pageInfo(req, res, { limit, offset, total: found.total }) });
  });

  router.get('/:id', (req, res) => send(res, rooms.get(id(req)))); // If-None-Match → 304 без тела

  router.get('/:id/schedule', requireAuth, (req, res) => {
    const roomId = id(req);
    const date = requireDate(req.query.date, 'date');
    res.json({ roomId, date, bookings: rooms.schedule(roomId, date) });
  });

  router.post('/', write, (req, res) => {
    const fields = parseRoom(req.body, false);
    let items = req.body.equipment === undefined ? [] : parseEquipmentItems(req.body.equipment);
    if (req.body.hasProjector !== undefined && req.body.equipment === undefined) {
      // совместимость с v1.0: hasProjector=true → оборудование «проектор»
      items = requireBool(req.body.hasProjector, 'hasProjector') ? [{ code: 'projector', quantity: 1 }] : [];
    }
    const room = rooms.create(req.actor, fields, items);
    send(res.status(201).set('Location', `/api/v1/rooms/${room.id}`), room);
  });

  router.patch('/:id', write, (req, res) => {
    send(res, rooms.update(req.actor, id(req), parseRoom(req.body, true), req.get('If-Match')));
  });

  // Полная замена набора оборудования комнаты (идемпотентно, PUT)
  router.put('/:id/equipment', write, (req, res) => {
    send(res, rooms.setEquipment(req.actor, id(req), parseEquipmentItems(req.body?.equipment)));
  });

  router.delete('/:id', write, (req, res) => {
    rooms.remove(req.actor, id(req));
    res.status(204).end();
  });

  return router;
};
