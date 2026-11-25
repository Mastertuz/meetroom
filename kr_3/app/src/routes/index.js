'use strict';

const express = require('express');
const { notFound } = require('../errors');

/** Карта API: путь → файл с обработчиками. Контрактный тест сверяет её с docs/openapi.yaml. */
const MOUNTS = {
  auth: require('./auth'),
  rooms: require('./rooms'),
  equipment: require('./equipment'),
  bookings: require('./bookings'),
  users: require('./users'),
  notifications: require('./notifications'),
  feedback: require('./feedback'),
  activity: require('./activity'),
  admin: require('./admin'),
};

function createApiRouter(ctx) {
  const api = express.Router();
  for (const [path, factory] of Object.entries(MOUNTS)) {
    api.use(`/${path}`, (req, res, next) => { res.locals.mount = req.baseUrl; next(); }, factory(ctx));
  }
  api.use((req, res, next) => next(notFound('Маршрут не найден')));
  return api;
}

module.exports = { createApiRouter };
