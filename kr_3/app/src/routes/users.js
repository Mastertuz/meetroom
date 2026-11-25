'use strict';

const express = require('express');
const { requireString } = require('../validation');
const { requireAuth } = require('../middleware');

module.exports = function usersRouter({ services, repos }) {
  const router = express.Router();
  router.use(requireAuth);

  // Справочник для выбора участников встречи. Приватность: только id и имя (без email и ролей),
  // поиск от 2 символов и не более 10 результатов — нельзя выгрузить всю базу сотрудников.
  router.get('/', (req, res) => {
    const q = requireString(String(req.query.q ?? ''), 'q', { min: 2, max: 50 });
    res.json({ users: repos.users.directory(q, req.user.id) });
  });

  // Права субъекта персональных данных: получить свои данные и удалить учётную запись
  router.get('/me/export', (req, res) => {
    res.set('Cache-Control', 'no-store').attachment('meetroom-my-data.json').json(services.auth.exportData(req.actor));
  });
  router.delete('/me', async (req, res) => {
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    res.json(await services.auth.deleteAccount(req.actor, password));
  });

  return router;
};
