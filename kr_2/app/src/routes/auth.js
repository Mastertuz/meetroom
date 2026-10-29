'use strict';

const express = require('express');
const jwt = require('../security/jwt');
const { hashPassword, hashPasswordSync, verifyPassword } = require('../security/password');
const { requireEmail, requirePassword, requireString } = require('../validation');
const { unauthorized } = require('../errors');
const { requireAuth, rateLimit } = require('../middleware');

// Фиктивный хэш: при входе с несуществующим email тоже тратим время на scrypt,
// чтобы по времени ответа нельзя было узнать, зарегистрирован ли адрес.
const DUMMY_HASH = hashPasswordSync('dummy-password-1');

module.exports = function authRouter({ db, prep, config, audit }) {
  const router = express.Router();
  const loginLimiter = rateLimit({ windowMs: config.loginWindowMs, max: config.loginMaxAttempts });
  const registerLimiter = rateLimit({ windowMs: config.loginWindowMs, max: config.registerMaxPerWindow });

  const issueToken = (user) => jwt.sign({ sub: user.id, role: user.role }, config.jwtSecret, config.jwtTtlSeconds);
  const publicUser = ({ id, email, name, role }) => ({ id, email, name, role });

  router.post('/register', registerLimiter, async (req, res) => {
    const email = requireEmail(req.body?.email);
    const name = requireString(req.body?.name, 'name', { min: 2, max: 100 });
    const password = requirePassword(req.body?.password);

    // роль всегда 'user' — повысить до admin может только администратор (защита от mass assignment)
    const passwordHash = await hashPassword(password);
    const { lastInsertRowid } = db
      .prepare('INSERT INTO users (email, name, password_hash) VALUES (?, ?, ?)')
      .run(email, name, passwordHash);
    const user = { id: Number(lastInsertRowid), email, name, role: 'user' };
    audit(user.id, 'register', 'user', user.id, req.ip);
    res.status(201).json({ token: issueToken(user), user });
  });

  router.post('/login', loginLimiter, async (req, res) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';

    const user = prep('SELECT * FROM users WHERE email = ?').get(email);
    const ok = (await verifyPassword(password, user ? user.password_hash : DUMMY_HASH)) && Boolean(user);
    if (!ok) {
      audit(user?.id ?? null, 'login_failed', 'user', user?.id ?? null, req.ip);
      throw unauthorized('Неверный email или пароль'); // одинаковое сообщение для обоих случаев
    }
    audit(user.id, 'login', 'user', user.id, req.ip);
    res.json({ token: issueToken(user), user: publicUser(user) });
  });

  router.get('/me', requireAuth, (req, res) => {
    res.json({ user: publicUser(req.user) });
  });

  return router;
};
