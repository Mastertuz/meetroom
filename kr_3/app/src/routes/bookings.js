'use strict';

const express = require('express');
const { requireString, requireInt, requireDateTime } = require('../validation');
const { badRequest } = require('../errors');
const { requireAuth } = require('../middleware');
const { parsePage, pageInfo, idempotency } = require('../http');
const { RULES } = require('../services/bookingRules');

function participantIds(value) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > RULES.MAX_PARTICIPANTS) {
    throw badRequest(`«participantIds» — массив не более ${RULES.MAX_PARTICIPANTS} элементов`);
  }
  return value.map((v) => requireInt(v, 'participantIds[]', { min: 1 }));
}

const PARSERS = {
  roomId: (v) => requireInt(v, 'roomId', { min: 1 }),
  title: (v) => requireString(v, 'title', { min: 1, max: 200 }),
  start: (v) => requireDateTime(v, 'start'),
  end: (v) => requireDateTime(v, 'end'),
};
const parseBooking = (body) => ({
  ...Object.fromEntries(Object.entries(PARSERS).map(([k, parse]) => [k, parse(body?.[k])])),
  participantIds: participantIds(body?.participantIds),
});

module.exports = function bookingsRouter({ services, repos }) {
  const router = express.Router();
  const { bookings } = services;
  router.use(requireAuth);
  const id = (req) => requireInt(req.params.id, 'id', { min: 1 });

  const list = (source) => (req, res) => {
    const { limit, offset } = parsePage(req.query, { defaultLimit: 50 });
    const found = source(req.actor, { all: req.query.all === 'true', limit, offset });
    res.json({ bookings: found.bookings, page: pageInfo(req, res, { limit, offset, total: found.total }) });
  };
  router.get('/my', list(bookings.mine)); // я организатор (по умолчанию — предстоящие и текущие)
  router.get('/invitations', list(bookings.invitations)); // меня пригласили (предстоящие)

  // Еженедельная серия: создаётся целиком или не создаётся вовсе
  router.post('/series', idempotency(repos.admin), (req, res) => {
    const weeks = requireInt(req.body?.weeks, 'weeks', { min: 2, max: RULES.MAX_SERIES_WEEKS });
    const series = bookings.createSeries(req.actor, { ...parseBooking(req.body), weeks });
    res.status(201).json(series);
  });
  router.delete('/series/:id', (req, res) => res.json({ cancelled: bookings.cancelSeries(req.actor, id(req)) }));

  router.get('/:id', (req, res) => res.json({ booking: bookings.get(req.actor, id(req)) }));

  router.post('/', idempotency(repos.admin), (req, res) => {
    const booking = bookings.create(req.actor, parseBooking(req.body));
    res.status(201).set('Location', `/api/v1/bookings/${booking.id}`).json({ booking });
  });

  // Частичное изменение: перенос по времени/комнате, тема, список участников
  router.patch('/:id', (req, res) => {
    const bookingId = id(req);
    const body = req.body || {};
    const fields = [...Object.keys(PARSERS), 'participantIds'].filter((k) => Object.prototype.hasOwnProperty.call(body, k));
    const patch = Object.fromEntries(fields.filter((k) => PARSERS[k]).map((k) => [k, PARSERS[k](body[k])]));
    patch.participantIds = participantIds(body.participantIds);
    if (fields.length === 0) {
      bookings.get(req.actor, bookingId); // сначала права и существование (403/404), затем ошибка формата
      throw badRequest('Нет полей для обновления');
    }
    res.json({ booking: bookings.update(req.actor, bookingId, patch) });
  });

  router.delete('/:id', (req, res) => {
    bookings.cancel(req.actor, id(req));
    res.status(204).end();
  });

  return router;
};
