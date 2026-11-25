'use strict';

module.exports = function feedbackRepository({ prep }) {
  return {
    insert: (userId, f) => Number(prep('INSERT INTO feedback (user_id, rating, category, message) VALUES (?, ?, ?, ?)')
      .run(userId, f.rating, f.category, f.message).lastInsertRowid),
    byId: (id) => prep('SELECT f.*, u.name AS user_name FROM feedback f LEFT JOIN users u ON u.id = f.user_id WHERE f.id = ?').get(id),
    mine: (userId) => prep('SELECT * FROM feedback WHERE user_id = ? ORDER BY id DESC LIMIT 50').all(userId),
    list(status, limit, offset) {
      const where = status ? 'WHERE f.status = ?' : '';
      const params = status ? [status] : [];
      return {
        total: prep(`SELECT COUNT(*) AS n FROM feedback f ${where}`).get(...params).n,
        rows: prep(`SELECT f.*, u.name AS user_name FROM feedback f LEFT JOIN users u ON u.id = f.user_id ${where}
                    ORDER BY f.id DESC LIMIT ? OFFSET ?`).all(...params, limit, offset),
      };
    },
    handle: (id, status, reply) => prep(
      `UPDATE feedback SET status = ?, reply = ?, handled_at = datetime('now', 'localtime') WHERE id = ?`).run(status, reply, id),
    summary: () => prep(`
      SELECT COUNT(*) AS total, ROUND(AVG(rating), 2) AS average,
             SUM(rating >= 4) AS satisfied, SUM(status = 'new') AS unprocessed FROM feedback`).get(),
    byCategory: () => prep('SELECT category, COUNT(*) AS n, ROUND(AVG(rating), 2) AS average FROM feedback GROUP BY category ORDER BY n DESC').all(),
  };
};
