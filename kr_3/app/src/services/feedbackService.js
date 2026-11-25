'use strict';

const { notFound } = require('../errors');

const CATEGORIES = ['bug', 'idea', 'usability', 'other'];
const STATUSES = ['new', 'in_progress', 'done', 'rejected'];

function createFeedbackService({ repos, events }) {
  const { feedback, notifications } = repos;
  const view = (f, withAuthor) => ({
    id: f.id, rating: f.rating, category: f.category, message: f.message, status: f.status, reply: f.reply,
    createdAt: f.created_at, handledAt: f.handled_at, ...(withAuthor && { author: f.user_name ?? null }),
  });

  function submit(actor, input) {
    const id = feedback.insert(actor.user.id, input);
    events.emit('feedback.created', { actor, entityId: id });
    return view(feedback.byId(id));
  }

  /** Ответ администратора: автор получает уведомление — пользователь видит, что отзыв не пропал. */
  function handle(actor, id, status, reply) {
    const f = feedback.byId(id);
    if (!f) throw notFound('Отзыв не найден');
    repos.transaction(() => {
      feedback.handle(id, status, reply);
      if (f.user_id && reply) notifications.insert(f.user_id, null, 'feedback_reply', `Ответ на ваш отзыв: ${reply}`.slice(0, 300));
    });
    events.emit('feedback.handled', { actor, entityId: id });
    return view(feedback.byId(id), true);
  }

  function list(status, limit, offset) {
    const { total, rows } = feedback.list(status, limit, offset);
    const s = feedback.summary();
    return {
      total, feedback: rows.map((f) => view(f, true)),
      summary: {
        total: s.total, average: s.average, unprocessed: s.unprocessed ?? 0,
        csat: s.total ? Math.round((100 * s.satisfied) / s.total) : null, // доля оценок 4–5
        byCategory: feedback.byCategory(),
      },
    };
  }

  const mine = (actor) => feedback.mine(actor.user.id).map((f) => view(f));

  return { submit, handle, list, mine };
}

module.exports = { createFeedbackService, CATEGORIES, STATUSES };
