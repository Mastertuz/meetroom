'use strict';

const express = require('express');
const { requireString, requireInt } = require('../validation');
const { badRequest } = require('../errors');
const { requireAuth, rateLimit } = require('../middleware');
const { CATEGORIES } = require('../services/feedbackService');

module.exports = function feedbackRouter({ services, config }) {
  const router = express.Router();
  router.use(requireAuth);
  const limiter = rateLimit({ windowMs: 60 * 60_000, max: config.feedbackMaxPerHour, keyFn: (req) => `u${req.user.id}` });

  router.post('/', limiter, (req, res) => {
    const rating = requireInt(req.body?.rating, 'rating', { min: 1, max: 5 });
    const category = requireString(req.body?.category, 'category', { min: 1, max: 20 });
    if (!CATEGORIES.includes(category)) throw badRequest('Неизвестная категория отзыва', { allowed: CATEGORIES });
    const message = requireString(req.body?.message, 'message', { min: 5, max: 1000 });
    res.status(201).json({ feedback: services.feedback.submit(req.actor, { rating, category, message }) });
  });

  router.get('/my', (req, res) => res.json({ feedback: services.feedback.mine(req.actor) }));

  return router;
};
