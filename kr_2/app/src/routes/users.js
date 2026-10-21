'use strict';

const express = require('express');
const { requireString } = require('../validation');
const { requireAuth } = require('../middleware');

module.exports = function usersRouter({ db }) {
  const router = express.Router();
  router.use(requireAuth);

  // Справочник для выбора участников встречи. Приватность: только id и имя (без email и ролей),
  // поиск от 2 символов и не более 10 результатов — нельзя выгрузить всю базу сотрудников.
  router.get('/', (req, res) => {
    const q = requireString(String(req.query.q ?? ''), 'q', { min: 2, max: 50 });
    const like = `%${q.toLowerCase().replace(/[\\%_]/g, '\\$&')}%`;
    const users = db.prepare(`
      SELECT id, name FROM users WHERE id <> ? AND ulower(name) LIKE ? ESCAPE '\\' ORDER BY name LIMIT 10`)
      .all(req.user.id, like);
    res.json({ users });
  });

  return router;
};
