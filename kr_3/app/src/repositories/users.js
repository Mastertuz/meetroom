'use strict';

// Запросы к таблицам пользователей. Репозитории — единственное место в приложении, где пишется SQL.

const like = (q) => `%${q.toLowerCase().replace(/[\\%_]/g, '\\$&')}%`;

module.exports = function usersRepository({ prep }) {
  return {
    byEmail: (email) => prep('SELECT * FROM users WHERE email = ?').get(email),
    byId: (id) => prep('SELECT id, email, name, role, is_active, created_at FROM users WHERE id = ?').get(id),
    withPassword: (id) => prep('SELECT * FROM users WHERE id = ?').get(id),
    create: (email, name, passwordHash) => Number(
      prep('INSERT INTO users (email, name, password_hash) VALUES (?, ?, ?)').run(email, name, passwordHash).lastInsertRowid),
    setPassword: (id, hash) => prep(
      `UPDATE users SET password_hash = ?, password_changed_at = datetime('now', 'localtime') WHERE id = ?`).run(hash, id),
    setRole: (id, role) => prep('UPDATE users SET role = ? WHERE id = ?').run(role, id),
    setActive: (id, active) => prep('UPDATE users SET is_active = ? WHERE id = ?').run(active ? 1 : 0, id),
    countActiveAdmins: () => prep(`SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND is_active = 1`).get().n,
    count: () => prep('SELECT COUNT(*) AS n FROM users').get().n,
    // справочник участников: только id и имя, заблокированные не предлагаются
    directory: (q, exceptId) => prep(`
      SELECT id, name FROM users WHERE id <> ? AND is_active = 1 AND ulower(name) LIKE ? ESCAPE '\\' ORDER BY name LIMIT 10`)
      .all(exceptId, like(q)),
    existingIds: (ids) => prep(`SELECT id FROM users WHERE is_active = 1 AND id IN (${ids.map(() => '?').join(',')})`).all(...ids),
    list(q, limit, offset) {
      const where = q ? `WHERE ulower(name) LIKE ? ESCAPE '\\' OR ulower(email) LIKE ? ESCAPE '\\'` : '';
      const params = q ? [like(q), like(q)] : [];
      return {
        total: prep(`SELECT COUNT(*) AS n FROM users ${where}`).get(...params).n,
        rows: prep(`SELECT id, email, name, role, is_active, created_at FROM users ${where} ORDER BY id LIMIT ? OFFSET ?`)
          .all(...params, limit, offset),
      };
    },
    /** Обезличивание по запросу пользователя: история броней комнат остаётся, персональные данные — нет. */
    anonymize: (id) => prep(`
      UPDATE users SET email = 'deleted-' || id || '@deleted.invalid', name = 'Удалённый пользователь',
             password_hash = '-', role = 'user', is_active = 0 WHERE id = ?`).run(id),
  };
};
