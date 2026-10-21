'use strict';

const express = require('express');
const { requireInt, requireBool } = require('../validation');
const { notFound, badRequest } = require('../errors');
const { requireAuth } = require('../middleware');
const { parsePage, pageInfo } = require('../http');

const toNotification = (n) => ({
  id: n.id, type: n.type, message: n.message, bookingId: n.booking_id,
  isRead: Boolean(n.is_read), createdAt: n.created_at,
});

module.exports = function notificationsRouter({ db }) {
  const router = express.Router();
  router.use(requireAuth);

  router.get('/', (req, res) => {
    const unreadOnly = req.query.unread === 'true' ? 1 : 0;
    const { limit, offset } = parsePage(req.query);
    const where = unreadOnly ? 'user_id = ? AND is_read = 0' : 'user_id = ?';
    const { n: total } = db.prepare(`SELECT COUNT(*) AS n FROM notifications WHERE ${where}`).get(req.user.id);
    const rows = db.prepare(`SELECT * FROM notifications WHERE ${where} ORDER BY id DESC LIMIT ? OFFSET ?`)
      .all(req.user.id, limit, offset);
    const { n: unread } = db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND is_read = 0').get(req.user.id);
    res.json({ notifications: rows.map(toNotification), unread, page: pageInfo(req, res, { limit, offset, total }) });
  });

  // Пометить все прочитанными (действие над коллекцией)
  router.post('/read-all', (req, res) => {
    const { changes } = db.prepare('UPDATE notifications SET is_read = 1 WHERE user_id = ? AND is_read = 0').run(req.user.id);
    res.json({ updated: Number(changes) });
  });

  router.patch('/:id', (req, res) => {
    const id = requireInt(req.params.id, 'id', { min: 1 });
    if (!requireBool(req.body?.isRead, 'isRead')) throw badRequest('Допустимо только isRead: true');
    // фильтр по user_id: чужое уведомление выглядит как несуществующее (нет утечки факта существования)
    const { changes } = db.prepare('UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?').run(id, req.user.id);
    if (!changes) throw notFound('Уведомление не найдено');
    res.json({ notification: toNotification(db.prepare('SELECT * FROM notifications WHERE id = ?').get(id)) });
  });

  return router;
};
