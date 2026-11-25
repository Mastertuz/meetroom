'use strict';

// RBAC: роль → набор разрешений. Маршруты проверяют разрешение, а не имя роли, поэтому новая роль
// (например, «менеджер переговорных») добавляется одной строкой здесь.
const USER = ['rooms:read', 'bookings:own', 'users:directory', 'notifications:own', 'feedback:create', 'account:own'];
const ROLES = Object.freeze({
  user: new Set(USER),
  admin: new Set([...USER, 'rooms:write', 'equipment:write', 'bookings:any', 'users:manage', 'stats:read', 'audit:read', 'feedback:manage', 'metrics:read']),
});

const can = (user, permission) => Boolean(user && ROLES[user.role]?.has(permission));

module.exports = { ROLES, can };
