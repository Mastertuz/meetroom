'use strict';

// Реакции на доменные события: кэш, аудит, метрики, активность. Новая реакция добавляется здесь, сервисы не меняются.

const AUDIT = {
  'user.registered': ['register', 'user'],
  'user.login': ['login', 'user'],
  'user.login_failed': ['login_failed', 'user'],
  'user.locked': ['login_locked', 'user'],
  'user.logout': ['logout', 'user'],
  'user.logout_all': ['logout_all', 'user'],
  'user.password_changed': ['password_change', 'user'],
  'user.exported': ['data_export', 'user'],
  'user.deleted': ['account_delete', 'user'],
  'user.role_changed': ['role_change', 'user'],
  'user.blocked': ['user_block', 'user'],
  'user.unblocked': ['user_unblock', 'user'],
  'session.reuse_detected': ['refresh_reuse', 'user'],
  'booking.created': ['booking_create', 'booking'],
  'booking.updated': ['booking_update', 'booking'],
  'booking.cancelled': ['booking_cancel', 'booking'],
  'series.created': ['series_create', 'booking_series'],
  'series.cancelled': ['series_cancel', 'booking_series'],
  'room.created': ['room_create', 'room'],
  'room.updated': ['room_update', 'room'],
  'room.equipment_set': ['room_equipment_set', 'room'],
  'room.deleted': ['room_delete', 'room'],
  'equipment.created': ['equipment_create', 'equipment'],
  'equipment.deleted': ['equipment_delete', 'equipment'],
  'feedback.created': ['feedback_create', 'feedback'],
  'feedback.handled': ['feedback_handle', 'feedback'],
};

function registerSubscribers({ events, cache, repos, metrics, activity }) {
  // ---- кэш ----
  const dropSchedule = (e) => (e.slots || []).forEach((s) => cache.invalidate(`schedule:${s.roomId}:${s.date}`));
  for (const t of ['booking.created', 'booking.updated', 'booking.cancelled', 'series.created', 'series.cancelled', 'user.deleted']) {
    events.on(t, dropSchedule);
  }
  const dropRooms = () => {
    cache.invalidate('rooms:');
    cache.invalidate('equipment:'); // roomsCount в справочнике зависит от комнат и их оборудования
  };
  for (const t of ['room.created', 'room.updated', 'room.equipment_set', 'room.deleted']) events.on(t, dropRooms);
  for (const t of ['equipment.created', 'equipment.deleted']) events.on(t, () => cache.invalidate('equipment:'));

  // ---- аудит ----
  for (const [type, [action, entity]] of Object.entries(AUDIT)) {
    events.on(type, (e) => repos.admin.audit(e.actor?.user?.id ?? e.userId ?? null, action, entity, e.entityId ?? null, e.actor?.ip ?? null));
  }

  // ---- метрики и активность ----
  events.on('*', (e) => {
    metrics.countEvent(e.type);
    if (e.actor?.sessionId) activity.record(e.actor, e.type);
  });
}

module.exports = { registerSubscribers };
