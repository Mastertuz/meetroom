'use strict';

const { badRequest } = require('../errors');
const { formatLocal, parseLocal, minutesOfDay, diffMinutes } = require('../time');

// Бизнес-правила бронирования. Чистые функции без обращения к БД — легко тестируются модульно.
const RULES = Object.freeze({
  WORK_START_MIN: 8 * 60,    // 08:00
  WORK_END_MIN: 21 * 60,     // 21:00
  SLOT_MIN: 15,              // сетка времени — 15 минут
  MIN_DURATION_MIN: 15,
  MAX_DURATION_MIN: 4 * 60,  // не более 4 часов
  MAX_DAYS_AHEAD: 30,        // бронировать можно не дальше, чем на 30 дней вперёд
  MAX_ACTIVE_PER_USER: 5,    // не более 5 предстоящих броней у одного пользователя
  MAX_PARTICIPANTS: 20,      // приглашённых на одну встречу (кроме организатора)
  MAX_SERIES_WEEKS: 5,       // повторов в еженедельной серии (пятый — через 28 дней, в пределах MAX_DAYS_AHEAD)
});

/**
 * Проверяет временной интервал брони. Бросает AppError(400) при нарушении.
 * @param {string} start 'YYYY-MM-DD HH:MM'
 * @param {string} end   'YYYY-MM-DD HH:MM'
 * @param {Date} now     текущее время (передаётся явно для тестируемости)
 */
function validateInterval(start, end, now = new Date()) {
  if (start.slice(0, 10) !== end.slice(0, 10)) {
    throw badRequest('Бронирование должно начинаться и заканчиваться в один день');
  }
  const duration = diffMinutes(start, end);
  if (duration <= 0) throw badRequest('Время окончания должно быть позже времени начала');

  const startMin = minutesOfDay(start);
  const endMin = minutesOfDay(end);
  if (startMin % RULES.SLOT_MIN !== 0 || endMin % RULES.SLOT_MIN !== 0) {
    throw badRequest(`Время должно быть кратно ${RULES.SLOT_MIN} минутам`);
  }
  if (duration < RULES.MIN_DURATION_MIN || duration > RULES.MAX_DURATION_MIN) {
    throw badRequest(`Длительность брони — от ${RULES.MIN_DURATION_MIN} мин до ${RULES.MAX_DURATION_MIN / 60} ч`);
  }
  if (startMin < RULES.WORK_START_MIN || endMin > RULES.WORK_END_MIN) {
    throw badRequest('Бронирование возможно только с 08:00 до 21:00');
  }
  const day = parseLocal(start).getDay();
  if (day === 0 || day === 6) throw badRequest('Бронирование в выходные дни недоступно');

  if (start <= formatLocal(now)) throw badRequest('Нельзя забронировать время в прошлом');

  const limit = new Date(now);
  limit.setDate(limit.getDate() + RULES.MAX_DAYS_AHEAD);
  if (start > formatLocal(limit)) {
    throw badRequest(`Бронировать можно не более чем на ${RULES.MAX_DAYS_AHEAD} дней вперёд`);
  }
  return { duration };
}

/** Пересекаются ли полуинтервалы [aStart, aEnd) и [bStart, bEnd). */
const overlaps = (aStart, aEnd, bStart, bEnd) => aStart < bEnd && bStart < aEnd;

/** Может ли пользователь отменить бронь: владелец или администратор, и бронь ещё не началась. */
function canCancel(booking, user, now = new Date()) {
  if (booking.status !== 'active') return { ok: false, reason: 'Бронь уже отменена' };
  if (booking.user_id !== user.id && user.role !== 'admin') return { ok: false, reason: 'Можно отменять только свои брони' };
  if (booking.start_at <= formatLocal(now)) return { ok: false, reason: 'Нельзя отменить начавшуюся или прошедшую бронь' };
  return { ok: true };
}

/** Изменять (переносить) можно только свою активную бронь, которая ещё не началась; администратор — любую. */
function canModify(booking, user, now = new Date()) {
  if (booking.status !== 'active') return { ok: false, reason: 'Отменённую бронь изменить нельзя' };
  if (booking.user_id !== user.id && user.role !== 'admin') return { ok: false, reason: 'Можно изменять только свои брони' };
  if (booking.start_at <= formatLocal(now)) return { ok: false, reason: 'Нельзя изменить начавшуюся или прошедшую бронь' };
  return { ok: true };
}

/** Участники + организатор не должны превышать вместимость комнаты. */
function validateCapacity(room, participantCount) {
  if (participantCount + 1 > room.capacity) {
    throw badRequest(`Вместимость комнаты «${room.name}» — ${room.capacity}, а приглашено ${participantCount + 1} с организатором`);
  }
}

module.exports = { RULES, validateInterval, overlaps, canCancel, canModify, validateCapacity };
