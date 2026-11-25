'use strict';

const express = require('express');
const { requireString, requireInt } = require('../validation');
const { badRequest } = require('../errors');
const { requirePermission } = require('../middleware');

module.exports = function equipmentRouter({ services }) {
  const router = express.Router();
  const { rooms } = services;
  const write = requirePermission('equipment:write');

  // Справочник оборудования (публичный, меняется редко — кэшируется)
  router.get('/', (req, res) => {
    res.set('Cache-Control', 'private, max-age=30').json({ equipment: rooms.listEquipment() });
  });

  router.post('/', write, (req, res) => {
    const code = requireString(req.body?.code, 'code', { min: 2, max: 30 });
    if (!/^[a-z][a-z0-9_]+$/.test(code)) throw badRequest('Код: строчные латинские буквы, цифры и «_», начинается с буквы');
    const name = requireString(req.body?.name, 'name', { min: 2, max: 60 });
    const equipment = rooms.addEquipment(req.actor, code, name);
    res.status(201).set('Location', `/api/v1/equipment/${equipment.id}`).json({ equipment });
  });

  // Нельзя удалить оборудование, которое назначено комнатам (FK RESTRICT → 409)
  router.delete('/:id', write, (req, res) => {
    rooms.removeEquipment(req.actor, requireInt(req.params.id, 'id', { min: 1 }));
    res.status(204).end();
  });

  return router;
};
