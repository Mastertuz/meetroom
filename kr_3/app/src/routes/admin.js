'use strict';

const express = require('express');
const { requirePermission } = require('../middleware');
const { requireInt, optionalInt, requireBool, requireString } = require('../validation');
const { badRequest } = require('../errors');
const { parsePage, pageInfo } = require('../http');
const { ROLES } = require('../security/permissions');
const { STATUSES } = require('../services/feedbackService');

module.exports = function adminRouter({ services, repos, cache, startedAt, config }) {
  const router = express.Router();
  const stats = requirePermission('stats:read');
  const id = (req) => requireInt(req.params.id, 'id', { min: 1 });

  // Статистика загрузки комнат — предагрегат room_load через представление v_room_load
  router.get('/stats', stats, (req, res) => {
    res.json({
      totals: repos.admin.totals(),
      rooms: repos.admin.roomLoad(),
      cache: { entries: cache.store.size, ...cache.stats },
      uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
    });
  });

  // Журнал аудита (постранично)
  router.get('/audit', requirePermission('audit:read'), (req, res) => {
    const { limit, offset } = parsePage(req.query, { defaultLimit: 100, maxLimit: 500 });
    const { total, rows } = repos.admin.auditList(limit, offset);
    res.json({ events: rows, page: pageInfo(req, res, { limit, offset, total }) });
  });

  // Состояние БД для эксплуатации: версия схемы, объёмы таблиц, политика хранения
  router.get('/db', stats, (req, res) => {
    const migrations = repos.admin.migrations();
    res.json({
      schemaVersion: migrations.at(-1).version,
      migrations,
      rows: repos.admin.tableSizes(),
      retention: {
        auditDays: config.auditRetentionDays, readNotificationsDays: config.notificationRetentionDays, activityDays: config.activityRetentionDays,
      },
    });
  });

  // Активность пользователей за период (без персональных данных)
  router.get('/activity', stats, (req, res) => {
    const days = optionalInt(req.query.days, 'days', { min: 1, max: 90 }) ?? 7;
    res.json(services.activity.report(days));
  });

  router.get('/users', requirePermission('users:manage'), (req, res) => {
    const q = req.query.q === undefined ? '' : requireString(String(req.query.q), 'q', { min: 0, max: 50 });
    const { limit, offset } = parsePage(req.query);
    const found = services.userAdmin.list(q, limit, offset);
    res.json({ users: found.users, page: pageInfo(req, res, { limit, offset, total: found.total }) });
  });

  router.patch('/users/:id', requirePermission('users:manage'), (req, res) => {
    const patch = {};
    if (req.body?.role !== undefined) {
      if (!Object.hasOwn(ROLES, req.body.role)) throw badRequest('Неизвестная роль', { allowed: Object.keys(ROLES) });
      patch.role = req.body.role;
    }
    if (req.body?.isActive !== undefined) patch.isActive = requireBool(req.body.isActive, 'isActive');
    if (Object.keys(patch).length === 0) throw badRequest('Нет полей для обновления');
    res.json({ user: services.userAdmin.update(req.actor, id(req), patch) });
  });

  router.get('/feedback', requirePermission('feedback:manage'), (req, res) => {
    const status = req.query.status ? String(req.query.status) : '';
    if (status && !STATUSES.includes(status)) throw badRequest('Неизвестный статус', { allowed: STATUSES });
    const { limit, offset } = parsePage(req.query);
    const found = services.feedback.list(status, limit, offset);
    res.json({ feedback: found.feedback, summary: found.summary, page: pageInfo(req, res, { limit, offset, total: found.total }) });
  });

  router.patch('/feedback/:id', requirePermission('feedback:manage'), (req, res) => {
    if (!STATUSES.includes(req.body?.status)) throw badRequest('Неизвестный статус', { allowed: STATUSES });
    const reply = req.body.reply === undefined ? null : requireString(req.body.reply, 'reply', { min: 1, max: 1000 });
    res.json({ feedback: services.feedback.handle(req.actor, id(req), req.body.status, reply) });
  });

  return router;
};
