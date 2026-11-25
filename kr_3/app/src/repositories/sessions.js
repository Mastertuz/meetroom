'use strict';

module.exports = function sessionsRepository({ prep }) {
  return {
    create: (s) => prep(`INSERT INTO sessions (id, user_id, device, browser, ip, created_at, last_used_at, expires_at)
                         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(s.id, s.userId, s.device, s.browser, s.ip, s.now, s.now, s.expiresAt),
    addToken: (hash, sessionId, now) => prep('INSERT INTO refresh_tokens (token_hash, session_id, created_at) VALUES (?, ?, ?)')
      .run(hash, sessionId, now),
    findToken: (hash) => prep(`
      SELECT t.token_hash, t.used_at, s.id AS session_id, s.user_id, s.expires_at, s.revoked_at
      FROM refresh_tokens t JOIN sessions s ON s.id = t.session_id WHERE t.token_hash = ?`).get(hash),
    markUsed: (hash, now) => prep('UPDATE refresh_tokens SET used_at = ? WHERE token_hash = ? AND used_at IS NULL').run(now, hash),
    touch: (id, now) => prep('UPDATE sessions SET last_used_at = ? WHERE id = ?').run(now, id),
    activeOf: (userId, now) => prep(`
      SELECT id, device, browser, ip, created_at, last_used_at, expires_at FROM sessions
      WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ? ORDER BY last_used_at DESC`).all(userId, now),
    revoke: (id, userId, reason, now) => Number(prep(
      'UPDATE sessions SET revoked_at = ?, revoke_reason = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL')
      .run(now, reason, id, userId).changes),
    /** Отзывает все сессии пользователя, кроме exceptId (если он задан). */
    revokeAll: (userId, reason, now, exceptId = '') => Number(prep(
      'UPDATE sessions SET revoked_at = ?, revoke_reason = ? WHERE user_id = ? AND id <> ? AND revoked_at IS NULL')
      .run(now, reason, userId, exceptId).changes),
    countActive: (now) => prep('SELECT COUNT(*) AS n FROM sessions WHERE revoked_at IS NULL AND expires_at > ?').get(now).n,
    /** Пользователь по действующей сессии: один запрос на каждый авторизованный HTTP-запрос. */
    principal: (sessionId, userId, now) => prep(`
      SELECT u.id, u.email, u.name, u.role, s.id AS session_id FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.id = ? AND s.user_id = ? AND s.revoked_at IS NULL AND s.expires_at > ? AND u.is_active = 1`)
      .get(sessionId, userId, now),
    throttle: (hash) => prep('SELECT fails, locked_until FROM login_throttle WHERE email_hash = ?').get(hash),
    registerFailure: (hash, threshold, lockUntil, now, windowStart) => prep(`
      INSERT INTO login_throttle (email_hash, fails, locked_until, updated_at) VALUES (?, 1, 0, ?)
      ON CONFLICT (email_hash) DO UPDATE SET
        fails = CASE WHEN updated_at < ? THEN 1 ELSE fails + 1 END,
        locked_until = CASE WHEN updated_at >= ? AND fails + 1 >= ? THEN ? ELSE 0 END,
        updated_at = excluded.updated_at`).run(hash, now, windowStart, windowStart, threshold, lockUntil),
    clearThrottle: (hash) => prep('DELETE FROM login_throttle WHERE email_hash = ?').run(hash),
  };
};
