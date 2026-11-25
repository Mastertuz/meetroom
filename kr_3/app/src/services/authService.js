'use strict';

const crypto = require('node:crypto');
const jwt = require('../security/jwt');
const { hashPassword, hashPasswordSync, verifyPassword } = require('../security/password');
const { AppError, unauthorized, badRequest, notFound } = require('../errors');
const { formatLocal } = require('../time');

// Фиктивный хэш: при входе с несуществующим email тоже тратим время на scrypt,
// чтобы по времени ответа нельзя было узнать, зарегистрирован ли адрес.
const DUMMY_HASH = hashPasswordSync('dummy-password-1');
const REUSE_GRACE_SECONDS = 10; // две вкладки могут обновить токен одновременно — это не кража

const sha256 = (v) => crypto.createHash('sha256').update(v).digest('hex');
const publicUser = ({ id, email, name, role }) => ({ id, email, name, role });

/**
 * Вход, сессии и токены.
 * Access-токен — JWT на 15 минут, живёт в памяти вкладки. Refresh-токен — случайные 256 бит, одноразовый,
 * в cookie HttpOnly; в БД лежит только его SHA-256.
 */
function createAuthService({ repos, config, clock, events }) {
  const now = () => Math.floor(clock().getTime() / 1000);

  const accessToken = (user, sessionId) => jwt.sign({ sub: user.id, role: user.role, sid: sessionId }, config.jwtSecret, config.jwtTtlSeconds);

  function newRefresh(sessionId) {
    const token = crypto.randomBytes(32).toString('base64url');
    repos.sessions.addToken(sha256(token), sessionId, now());
    return token;
  }

  function openSession(user, client) {
    const id = crypto.randomUUID();
    const t = now();
    const refreshToken = repos.transaction(() => {
      repos.sessions.create({
        id, userId: user.id, device: client.device, browser: client.browser, ip: client.ip ?? null, now: t, expiresAt: t + config.sessionTtlSeconds,
      });
      return newRefresh(id);
    });
    return { token: accessToken(user, id), expiresIn: config.jwtTtlSeconds, refresh: refreshToken, user: publicUser(user), sessionId: id };
  }

  const actorFor = (user, client, sessionId) => ({ ...client, user, sessionId });

  async function register({ email, name, password }, client) {
    // роль всегда 'user' — повысить до admin может только администратор (защита от mass assignment)
    const id = repos.users.create(email, name, await hashPassword(password));
    const user = { id, email, name, role: 'user' };
    const opened = openSession(user, client);
    events.emit('user.registered', { actor: actorFor(user, client, opened.sessionId), entityId: id });
    return opened;
  }

  function rejectIfLocked(key) {
    const state = repos.sessions.throttle(key);
    if (state && state.locked_until > now()) {
      throw new AppError(429, 'ACCOUNT_LOCKED', 'Слишком много неудачных попыток входа. Повторите позже',
        { retryAfterSeconds: state.locked_until - now() });
    }
  }

  function registerFailure(key, userId, client) {
    const t = now();
    repos.sessions.registerFailure(key, config.lockThreshold, t + config.lockSeconds, t, t - config.lockSeconds);
    const payload = { actor: { ip: client.ip }, userId, entityId: userId };
    events.emit('user.login_failed', payload);
    if (repos.sessions.throttle(key).locked_until > t) events.emit('user.locked', payload);
  }

  async function login({ email, password }, client) {
    const key = sha256(email);
    rejectIfLocked(key);
    const user = repos.users.byEmail(email);
    const hash = user?.is_active ? user.password_hash : DUMMY_HASH; // заблокированный и неизвестный проверяются так же долго
    if (!(await verifyPassword(password, hash)) || !user?.is_active) {
      registerFailure(key, user?.id ?? null, client);
      throw unauthorized('Неверный email или пароль'); // одинаковое сообщение для всех причин отказа
    }
    repos.sessions.clearThrottle(key);
    const opened = openSession(user, client);
    events.emit('user.login', { actor: actorFor(user, client, opened.sessionId), entityId: user.id });
    return opened;
  }

  /** Обмен refresh-токена: старый гасится, выдаётся новый. Повторное предъявление погашенного отзывает всю сессию. */
  function refresh(token, client) {
    const row = token ? repos.sessions.findToken(sha256(token)) : undefined;
    const t = now();
    if (!row || row.revoked_at || row.expires_at <= t) throw unauthorized('Сессия завершена, войдите снова');
    const user = repos.users.byId(row.user_id);
    if (!user?.is_active) throw unauthorized('Сессия завершена, войдите снова');
    if (row.used_at !== null) {
      if (t - row.used_at <= REUSE_GRACE_SECONDS) {
        return { token: accessToken(user, row.session_id), expiresIn: config.jwtTtlSeconds, refresh: null, user: publicUser(user) };
      }
      repos.sessions.revoke(row.session_id, row.user_id, 'reuse', t);
      events.emit('session.reuse_detected', { actor: { ip: client.ip }, userId: row.user_id, entityId: row.user_id });
      throw unauthorized('Сессия завершена, войдите снова');
    }
    const next = repos.transaction(() => {
      repos.sessions.markUsed(row.token_hash, t);
      repos.sessions.touch(row.session_id, t);
      return newRefresh(row.session_id);
    });
    return { token: accessToken(user, row.session_id), expiresIn: config.jwtTtlSeconds, refresh: next, user: publicUser(user) };
  }

  /** Проверка access-токена: подпись и срок — по JWT, отзыв и блокировка — по таблице сессий. */
  function principal(token) {
    const payload = jwt.verify(token, config.jwtSecret);
    if (!payload?.sid) return undefined;
    const row = repos.sessions.principal(payload.sid, payload.sub, now());
    return row && { user: publicUser(row), sessionId: row.session_id };
  }

  function logout(actor) {
    repos.sessions.revoke(actor.sessionId, actor.user.id, 'logout', now());
    events.emit('user.logout', { actor, entityId: actor.user.id });
  }

  function logoutAll(actor) {
    const revoked = repos.sessions.revokeAll(actor.user.id, 'logout_all', now());
    events.emit('user.logout_all', { actor, entityId: actor.user.id });
    return revoked;
  }

  const sessions = (actor) => repos.sessions.activeOf(actor.user.id, now()).map((s) => ({
    id: s.id, device: s.device, browser: s.browser, ip: s.ip, current: s.id === actor.sessionId,
    createdAt: new Date(s.created_at * 1000).toISOString(), lastUsedAt: new Date(s.last_used_at * 1000).toISOString(),
  }));

  function revokeSession(actor, id) {
    if (!repos.sessions.revoke(id, actor.user.id, 'user', now())) throw notFound('Сессия не найдена');
  }

  async function changePassword(actor, current, next) {
    const row = repos.users.withPassword(actor.user.id);
    if (!(await verifyPassword(current, row.password_hash))) throw badRequest('Текущий пароль указан неверно');
    if (current === next) throw badRequest('Новый пароль должен отличаться от текущего');
    repos.users.setPassword(row.id, await hashPassword(next));
    const revoked = repos.sessions.revokeAll(row.id, 'password', now(), actor.sessionId); // чужие входы прекращаются сразу
    events.emit('user.password_changed', { actor, entityId: row.id });
    return revoked;
  }

  /** Выгрузка своих данных (152-ФЗ, право субъекта на доступ). */
  function exportData(actor) {
    const { user } = actor;
    const profile = repos.users.byId(user.id);
    events.emit('user.exported', { actor, entityId: user.id });
    return {
      profile: { id: profile.id, email: profile.email, name: profile.name, role: profile.role, createdAt: profile.created_at },
      bookings: repos.bookings.exportOf(user.id),
      notifications: repos.notifications.list(user.id, false, 1000, 0).rows.map((n) => ({ type: n.type, message: n.message, createdAt: n.created_at })),
      feedback: repos.feedback.mine(user.id).map((f) => ({ rating: f.rating, category: f.category, message: f.message, createdAt: f.created_at })),
      sessions: sessions(actor),
    };
  }

  /** Удаление учётной записи: будущие брони отменяются, персональные данные обезличиваются, сессии прекращаются. */
  async function deleteAccount(actor, password) {
    const row = repos.users.withPassword(actor.user.id);
    if (!(await verifyPassword(password, row.password_hash))) throw badRequest('Пароль указан неверно');
    if (row.role === 'admin' && repos.users.countActiveAdmins() <= 1) throw badRequest('Нельзя удалить единственного администратора');
    const slots = repos.transaction(() => {
      const future = repos.bookings.futureOfUser(row.id, formatLocal(clock()));
      for (const b of future) {
        repos.bookings.cancel(b.id);
        for (const p of repos.bookings.participants(b.id)) {
          repos.notifications.insert(p.id, b.id, 'booking_cancelled', `Встреча отменена: «${b.title}», ${b.room_name}, ${b.start_at}`);
        }
      }
      repos.sessions.revokeAll(row.id, 'deleted', now());
      repos.users.anonymize(row.id);
      return future.map((b) => ({ roomId: b.room_id, date: b.start_at.slice(0, 10) }));
    });
    events.emit('user.deleted', { actor, entityId: row.id, slots });
    return { cancelledBookings: slots.length };
  }

  return { register, login, refresh, principal, logout, logoutAll, sessions, revokeSession, changePassword, exportData, deleteAccount };
}

module.exports = { createAuthService };
