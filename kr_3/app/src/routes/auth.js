'use strict';

const express = require('express');
const { requireEmail, requirePassword, requireString } = require('../validation');
const { requireAuth, rateLimit, sameOrigin } = require('../middleware');
const { badRequest } = require('../errors');
const { readCookie } = require('../http');

const COOKIE = 'mr_refresh';
const SESSION_ID_RE = /^[0-9a-f-]{36}$/;

module.exports = function authRouter({ services, config }) {
  const router = express.Router();
  const { auth } = services;
  const loginLimiter = rateLimit({ windowMs: config.loginWindowMs, max: config.loginMaxAttempts });
  const registerLimiter = rateLimit({ windowMs: config.loginWindowMs, max: config.registerMaxPerWindow });
  const refreshLimiter = rateLimit({ windowMs: 60_000, max: config.refreshMaxPerMinute });

  // HttpOnly — скрипту недоступна (XSS не украдёт), SameSite=Strict — не уходит с чужого сайта (CSRF),
  // Path — отправляется только на адреса входа, а не с каждым запросом
  const cookieOptions = { httpOnly: true, sameSite: 'strict', secure: config.cookieSecure, path: '/api/v1/auth' };

  function reply(res, status, opened) {
    res.set('Cache-Control', 'no-store');
    if (opened.refresh) res.cookie(COOKIE, opened.refresh, { ...cookieOptions, maxAge: config.sessionTtlSeconds * 1000 });
    res.status(status).json({ token: opened.token, expiresIn: opened.expiresIn, user: opened.user });
  }

  router.post('/register', registerLimiter, async (req, res) => {
    const input = {
      email: requireEmail(req.body?.email),
      name: requireString(req.body?.name, 'name', { min: 2, max: 100 }),
      password: requirePassword(req.body?.password),
    };
    reply(res, 201, await auth.register(input, req.client));
  });

  router.post('/login', loginLimiter, async (req, res) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    reply(res, 200, await auth.login({ email, password }, req.client));
  });

  router.post('/refresh', refreshLimiter, sameOrigin, (req, res) => {
    reply(res, 200, auth.refresh(readCookie(req, COOKIE), req.client));
  });

  router.post('/logout', requireAuth, (req, res) => {
    auth.logout(req.actor);
    res.clearCookie(COOKIE, cookieOptions).status(204).end();
  });

  router.post('/logout-all', requireAuth, (req, res) => {
    const revoked = auth.logoutAll(req.actor);
    res.clearCookie(COOKIE, cookieOptions).json({ revoked });
  });

  router.get('/me', requireAuth, (req, res) => res.json({ user: req.user }));

  router.get('/sessions', requireAuth, (req, res) => res.json({ sessions: auth.sessions(req.actor) }));

  router.delete('/sessions/:id', requireAuth, (req, res) => {
    if (!SESSION_ID_RE.test(req.params.id)) throw badRequest('Некорректный идентификатор сессии');
    auth.revokeSession(req.actor, req.params.id);
    res.status(204).end();
  });

  router.post('/password', loginLimiter, requireAuth, async (req, res) => {
    const current = typeof req.body?.currentPassword === 'string' ? req.body.currentPassword : '';
    const revokedSessions = await auth.changePassword(req.actor, current, requirePassword(req.body?.newPassword));
    res.json({ revokedSessions });
  });

  return router;
};
