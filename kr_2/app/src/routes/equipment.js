'use strict';

const express = require('express');
const { requireString, requireInt } = require('../validation');
const { badRequest, notFound } = require('../errors');
const { requireRole } = require('../middleware');

module.exports = function equipmentRouter({ db, cache, audit }) {
  const router = express.Router();

  // Справочник оборудования (публичный, меняется редко — кэшируется)
  router.get('/', (req, res) => {
    const equipment = cache.wrap('equipment:list', () => db.prepare(`
      SELECT e.id, e.code, e.name,
             (SELECT COUNT(*) FROM room_equipment re JOIN rooms r ON r.id = re.room_id
               WHERE re.equipment_id = e.id AND r.is_active = 1) AS rooms_count
      FROM equipment e ORDER BY e.name`).all()
      .map((e) => ({ id: e.id, code: e.code, name: e.name, roomsCount: e.rooms_count })));
    res.set('Cache-Control', 'private, max-age=30');
    res.json({ equipment });
  });

  router.post('/', requireRole('admin'), (req, res) => {
    const code = requireString(req.body?.code, 'code', { min: 2, max: 30 });
    if (!/^[a-z][a-z0-9_]+$/.test(code)) throw badRequest('Код: строчные латинские буквы, цифры и «_», начинается с буквы');
    const name = requireString(req.body?.name, 'name', { min: 2, max: 60 });
    const { lastInsertRowid } = db.prepare('INSERT INTO equipment (code, name) VALUES (?, ?)').run(code, name);
    cache.invalidate('equipment:');
    audit(req.user.id, 'equipment_create', 'equipment', Number(lastInsertRowid), req.ip);
    res.status(201).set('Location', `/api/v1/equipment/${lastInsertRowid}`)
      .json({ equipment: { id: Number(lastInsertRowid), code, name, roomsCount: 0 } });
  });

  // Нельзя удалить оборудование, которое назначено комнатам (FK RESTRICT → 409)
  router.delete('/:id', requireRole('admin'), (req, res) => {
    const id = requireInt(req.params.id, 'id', { min: 1 });
    const { changes } = db.prepare('DELETE FROM equipment WHERE id = ?').run(id);
    if (!changes) throw notFound('Оборудование не найдено');
    cache.invalidate('equipment:');
    audit(req.user.id, 'equipment_delete', 'equipment', id, req.ip);
    res.status(204).end();
  });

  return router;
};
