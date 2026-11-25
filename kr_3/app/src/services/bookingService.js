'use strict';

const { badRequest, notFound, forbidden, conflict, AppError } = require('../errors');
const { formatLocal, parseLocal } = require('../time');
const { can } = require('../security/permissions');
const { RULES, validateInterval, canCancel, canModify, validateCapacity } = require('./bookingRules');

const hhmm = (t) => t.slice(11);
const describe = (b, roomName) =>
  `«${b.title}», ${roomName}, ${b.start_at.slice(8, 10)}.${b.start_at.slice(5, 7)} ${hhmm(b.start_at)}–${hhmm(b.end_at)}`;
const slotOf = (b) => ({ roomId: b.room_id, date: b.start_at.slice(0, 10) });

/** Сценарии бронирования. Не знает ни про HTTP, ни про SQL: получает готовые данные и репозитории. */
function createBookingService({ repos, clock, events }) {
  const { bookings, rooms, users, notifications } = repos;

  const notify = (userIds, bookingId, type, message) =>
    userIds.forEach((id) => notifications.insert(id, bookingId, type, message.slice(0, 300))); // внутри транзакции: нет уведомления без брони

  const mayManage = (b, user) => b.user_id === user.id || can(user, 'bookings:any');

  function checkedParticipants(ids, organizerId) {
    if (ids === undefined) return undefined;
    if (new Set(ids).size !== ids.length) throw badRequest('В «participantIds» есть повторяющиеся пользователи');
    if (ids.includes(organizerId)) throw badRequest('Организатор не указывается среди участников');
    if (ids.length && users.existingIds(ids).length !== ids.length) throw badRequest('Среди участников есть несуществующие пользователи');
    return ids;
  }

  function activeRoom(roomId, participantCount) {
    const room = rooms.active(roomId);
    if (!room) throw notFound('Комната не найдена');
    validateCapacity(room, participantCount);
    return room;
  }

  function checkQuota(userId, extra, now) {
    if (bookings.countFuture(userId, formatLocal(now)) + extra > RULES.MAX_ACTIVE_PER_USER) {
      throw badRequest(`Нельзя иметь больше ${RULES.MAX_ACTIVE_PER_USER} предстоящих бронирований`);
    }
  }

  function rejectOverlap(roomId, start, end, exceptId) {
    const clash = bookings.findOverlap(roomId, start, end, exceptId);
    if (clash) {
      events.emit('booking.conflict');
      throw conflict('BOOKING_OVERLAP', `Комната занята с ${hhmm(clash.start_at)} до ${hhmm(clash.end_at)}`);
    }
  }

  function view(b, { viewerId, withParticipants = true } = {}) {
    return {
      id: b.id, roomId: b.room_id, roomName: b.room_name, title: b.title,
      start: b.start_at, end: b.end_at, status: b.status, seriesId: b.series_id ?? null, createdAt: b.created_at,
      ...(b.organizer_name && { organizer: { id: b.user_id, name: b.organizer_name } }),
      ...(withParticipants && { participants: bookings.participants(b.id) }),
      ...(viewerId !== undefined && { isOrganizer: b.user_id === viewerId }),
    };
  }

  const page = (found) => ({ total: found.total, bookings: found.rows.map((b) => view(b, { withParticipants: false })) });
  const mine = (actor, query) => page(bookings.mine(actor.user.id, { ...query, now: formatLocal(clock()) }));
  const invitations = (actor, query) => page(bookings.invitations(actor.user.id, { ...query, now: formatLocal(clock()) }));

  function get(actor, id) {
    const b = bookings.byId(id);
    if (!b) throw notFound('Бронь не найдена');
    if (!mayManage(b, actor.user) && !bookings.isParticipant(id, actor.user.id)) throw forbidden();
    return view(b, { viewerId: actor.user.id });
  }

  /** Вставка одной брони с участниками и приглашениями; вызывается внутри транзакции. */
  function place(actor, data, room, seriesId) {
    const id = bookings.insert({ ...data, userId: actor.user.id, seriesId });
    bookings.setParticipants(id, data.participantIds);
    const created = bookings.byId(id);
    notify(data.participantIds, id, 'booking_invited', `${actor.user.name} приглашает на встречу ${describe(created, room.name)}`);
    return created;
  }

  // Все проверки, вставка, участники и уведомления — в одной транзакции (нет гонки «проверил → вставил»)
  function create(actor, input) {
    const now = clock();
    const data = { ...input, participantIds: checkedParticipants(input.participantIds, actor.user.id) ?? [] };
    validateInterval(data.start, data.end, now);
    const created = repos.transaction(() => {
      const room = activeRoom(data.roomId, data.participantIds.length);
      checkQuota(actor.user.id, 1, now);
      rejectOverlap(data.roomId, data.start, data.end);
      return place(actor, data, room);
    });
    events.emit('booking.created', { actor, entityId: created.id, slots: [slotOf(created)] });
    return view(created, { viewerId: actor.user.id });
  }

  /** Даты еженедельной серии: тот же день недели и время через 7, 14, … дней. */
  function weeklyDates(start, end, weeks) {
    return Array.from({ length: weeks }, (_, i) => {
      const shift = (value) => {
        const d = parseLocal(value);
        d.setDate(d.getDate() + i * 7);
        return formatLocal(d);
      };
      return { start: shift(start), end: shift(end) };
    });
  }

  /** Серия создаётся целиком или не создаётся вовсе: при занятом времени возвращаются все конфликтующие даты. */
  function createSeries(actor, input) {
    const now = clock();
    const participantIds = checkedParticipants(input.participantIds, actor.user.id) ?? [];
    const dates = weeklyDates(input.start, input.end, input.weeks);
    for (const d of dates) validateInterval(d.start, d.end, now);

    const result = repos.transaction(() => {
      const room = activeRoom(input.roomId, participantIds.length);
      checkQuota(actor.user.id, dates.length, now);
      const busy = dates.filter((d) => bookings.findOverlap(input.roomId, d.start, d.end)).map((d) => d.start.slice(0, 10));
      if (busy.length) {
        events.emit('booking.conflict');
        throw new AppError(409, 'SERIES_OVERLAP', `Комната занята: ${busy.join(', ')}. Серия не создана`, { busyDates: busy });
      }
      const seriesId = bookings.insertSeries(actor.user.id, dates.length);
      return { seriesId, rows: dates.map((d) => place(actor, { ...input, ...d, participantIds }, room, seriesId)) };
    });
    events.emit('series.created', { actor, entityId: result.seriesId, slots: result.rows.map(slotOf) });
    return { seriesId: result.seriesId, bookings: result.rows.map((b) => view(b, { viewerId: actor.user.id })) };
  }

  function cancelSeries(actor, seriesId) {
    const owner = bookings.seriesOwner(seriesId);
    if (owner === undefined) throw notFound('Серия не найдена');
    if (owner !== actor.user.id && !can(actor.user, 'bookings:any')) throw forbidden('Можно отменять только свои брони');
    const rows = repos.transaction(() => {
      const future = bookings.seriesFuture(seriesId, formatLocal(clock()));
      for (const b of future) cancelOne(b);
      return future;
    });
    events.emit('series.cancelled', { actor, entityId: seriesId, slots: rows.map(slotOf) });
    return rows.length;
  }

  function cancelOne(b) {
    bookings.cancel(b.id);
    notify(bookings.participants(b.id).map((p) => p.id), b.id, 'booking_cancelled', `Встреча отменена: ${describe(b, b.room_name)}`);
  }

  function guard(check, b, user) {
    if (check.ok) return;
    if (!mayManage(b, user)) throw forbidden(check.reason);
    throw badRequest(check.reason);
  }

  function update(actor, id, patch) {
    const current = bookings.byId(id);
    if (!current) throw notFound('Бронь не найдена');
    guard(canModify(current, actor.user, clock()), current, actor.user);
    const next = {
      roomId: patch.roomId ?? current.room_id, title: patch.title ?? current.title,
      start: patch.start ?? current.start_at, end: patch.end ?? current.end_at,
    };
    const participantIds = checkedParticipants(patch.participantIds, current.user_id);
    const moved = next.roomId !== current.room_id || next.start !== current.start_at || next.end !== current.end_at;
    if (moved) validateInterval(next.start, next.end, clock());

    const updated = repos.transaction(() => {
      const before = bookings.participants(id).map((p) => p.id);
      const room = activeRoom(next.roomId, (participantIds ?? before).length);
      rejectOverlap(next.roomId, next.start, next.end, id); // свою же бронь не считаем конфликтом
      bookings.update(id, next);
      const fresh = bookings.byId(id);
      if (participantIds) {
        bookings.setParticipants(id, participantIds);
        notify(participantIds.filter((u) => !before.includes(u)), id, 'booking_invited',
          `${actor.user.name} приглашает на встречу ${describe(fresh, room.name)}`);
      }
      if (moved) notify(participantIds ?? before, id, 'booking_rescheduled', `Встреча перенесена: ${describe(fresh, room.name)}`);
      return fresh;
    });
    events.emit('booking.updated', { actor, entityId: id, slots: [slotOf(current), slotOf(updated)] });
    return view(updated, { viewerId: actor.user.id });
  }

  // Отмена — логическое удаление (статус cancelled), участники получают уведомление
  function cancel(actor, id) {
    const b = bookings.byId(id);
    if (!b) throw notFound('Бронь не найдена');
    guard(canCancel(b, actor.user, clock()), b, actor.user);
    repos.transaction(() => cancelOne(b));
    events.emit('booking.cancelled', { actor, entityId: id, slots: [slotOf(b)] });
  }

  return { mine, invitations, get, create, createSeries, cancelSeries, update, cancel };
}

module.exports = { createBookingService };
