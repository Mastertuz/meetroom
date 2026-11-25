'use strict';

const express = require('express');
const { requireInt, requireBool } = require('../validation');
const { notFound, badRequest } = require('../errors');
const { requireAuth } = require('../middleware');
const { parsePage, pageInfo } = require('../http');

const view = (n) => ({
  id: n.id, type: n.type, message: n.message, bookingId: n.booking_id,
  isRead: Boolean(n.is_read), createdAt: n.created_at,
});

module.exports = function notificationsRouter({ repos: { notifications } }) {
  const router = express.Router();
  router.use(requireAuth);

  router.get('/', (req, res) => {
    const { limit, offset } = parsePage(req.query);
    const found = notifications.list(req.user.id, req.query.unread === 'true', limit, offset);
    res.json({ notifications: found.rows.map(view), unread: found.unread, page: pageInfo(req, res, { limit, offset, total: found.total }) });
  });

  // Пометить все прочитанными (действие над коллекцией)
  router.post('/read-all', (req, res) => res.json({ updated: notifications.readAll(req.user.id) }));

  router.patch('/:id', (req, res) => {
    const id = requireInt(req.params.id, 'id', { min: 1 });
    if (!requireBool(req.body?.isRead, 'isRead')) throw badRequest('Допустимо только isRead: true');
    if (!notifications.read(id, req.user.id)) throw notFound('Уведомление не найдено');
    res.json({ notification: view(notifications.byId(id)) });
  });

  return router;
};
