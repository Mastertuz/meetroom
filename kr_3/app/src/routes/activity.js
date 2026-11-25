'use strict';

const express = require('express');
const { requireString } = require('../validation');
const { badRequest } = require('../errors');
const { requireAuth } = require('../middleware');

module.exports = function activityRouter({ services }) {
  const router = express.Router();

  // Действия в интерфейсе (открытие раздела, формы). 202: событие принято в буфер, запись в БД — пачкой.
  router.post('/', requireAuth, (req, res) => {
    const event = requireString(req.body?.event, 'event', { min: 3, max: 40 });
    if (!services.activity.CLIENT_EVENTS.has(event)) throw badRequest('Неизвестное событие', { allowed: [...services.activity.CLIENT_EVENTS] });
    res.status(202).json({ recorded: services.activity.trackClient(req.actor, event) });
  });

  return router;
};
