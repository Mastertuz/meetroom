'use strict';

const { badRequest, notFound } = require('../errors');

/** Управление учётными записями: роль и блокировка. */
function createUserAdminService({ repos, clock, events }) {
  const { users, sessions } = repos;
  const view = (u) => ({ id: u.id, email: u.email, name: u.name, role: u.role, isActive: Boolean(u.is_active), createdAt: u.created_at });

  function list(q, limit, offset) {
    const { total, rows } = users.list(q, limit, offset);
    return { total, users: rows.map(view) };
  }

  function update(actor, id, { role, isActive }) {
    const target = users.byId(id);
    if (!target) throw notFound('Пользователь не найден');
    // администратор не может лишить прав самого себя: в системе всегда остаётся хотя бы один действующий администратор
    if (id === actor.user.id) throw badRequest('Нельзя менять роль и блокировку собственной учётной записи');
    repos.transaction(() => {
      if (role !== undefined && role !== target.role) users.setRole(id, role);
      if (isActive !== undefined) {
        users.setActive(id, isActive);
        if (!isActive) sessions.revokeAll(id, 'admin', Math.floor(clock().getTime() / 1000));
      }
    });
    if (role !== undefined && role !== target.role) events.emit('user.role_changed', { actor, entityId: id });
    if (isActive !== undefined && isActive !== Boolean(target.is_active)) {
      events.emit(isActive ? 'user.unblocked' : 'user.blocked', { actor, entityId: id });
    }
    return view(users.byId(id));
  }

  return { list, update };
}

module.exports = { createUserAdminService };
