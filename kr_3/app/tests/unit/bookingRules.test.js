'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { validateInterval, overlaps, canCancel, RULES } = require('../../src/services/bookingRules');

// «Сейчас» — понедельник 21.09.2026, 09:00
const NOW = new Date(2026, 8, 21, 9, 0);
const ok = (s, e) => assert.doesNotThrow(() => validateInterval(s, e, NOW));
const bad = (s, e, re) => assert.throws(() => validateInterval(s, e, NOW), (err) => err.status === 400 && re.test(err.message));

test('корректный интервал в рабочее время принимается', () => {
  ok('2026-09-22 10:00', '2026-09-22 11:30');
  ok('2026-09-21 09:15', '2026-09-21 09:30'); // сегодня, но позже текущего времени
});

test('начало в прошлом отклоняется', () => {
  bad('2026-09-21 08:00', '2026-09-21 08:30', /прошлом/);
  bad('2026-09-21 09:00', '2026-09-21 09:30', /прошлом/); // ровно «сейчас» — тоже нельзя
});

test('конец раньше начала или равен ему', () => {
  bad('2026-09-22 11:00', '2026-09-22 10:00', /позже/);
  bad('2026-09-22 11:00', '2026-09-22 11:00', /позже/);
});

test('время вне сетки 15 минут', () => {
  bad('2026-09-22 10:10', '2026-09-22 11:00', /кратно/);
});

test('ограничения длительности', () => {
  ok('2026-09-22 10:00', '2026-09-22 14:00'); // ровно 4 часа
  bad('2026-09-22 10:00', '2026-09-22 14:15', /Длительность/);
});

test('рабочие часы 08:00–21:00', () => {
  bad('2026-09-22 07:45', '2026-09-22 08:30', /08:00/);
  bad('2026-09-22 20:30', '2026-09-22 21:15', /08:00/);
  ok('2026-09-22 20:00', '2026-09-22 21:00');
});

test('выходные дни запрещены', () => {
  bad('2026-09-26 10:00', '2026-09-26 11:00', /выходные/); // суббота
});

test('разные дни начала и конца', () => {
  bad('2026-09-22 20:00', '2026-09-23 09:00', /один день/);
});

test(`не дальше ${RULES.MAX_DAYS_AHEAD} дней вперёд`, () => {
  ok('2026-10-21 08:00', '2026-10-21 09:00');  // ровно 30 дней, но раньше 09:00 «сейчас» — внутри лимита
  bad('2026-10-22 10:00', '2026-10-22 11:00', /дней вперёд/);
});

test('overlaps: полуинтервалы', () => {
  assert.equal(overlaps('10:00', '11:00', '10:30', '11:30'), true);
  assert.equal(overlaps('10:00', '11:00', '11:00', '12:00'), false); // стык — не пересечение
  assert.equal(overlaps('10:00', '12:00', '10:30', '11:00'), true);  // вложенный
  assert.equal(overlaps('10:00', '11:00', '09:00', '10:00'), false);
});

test('canCancel: владелец, администратор, чужой, прошедшая', () => {
  const booking = { user_id: 1, status: 'active', start_at: '2026-09-22 10:00' };
  assert.equal(canCancel(booking, { id: 1, role: 'user' }, NOW).ok, true);
  assert.equal(canCancel(booking, { id: 2, role: 'admin' }, NOW).ok, true);
  assert.equal(canCancel(booking, { id: 2, role: 'user' }, NOW).ok, false);
  assert.equal(canCancel({ ...booking, start_at: '2026-09-21 08:00' }, { id: 1, role: 'user' }, NOW).ok, false);
  assert.equal(canCancel({ ...booking, status: 'cancelled' }, { id: 1, role: 'user' }, NOW).ok, false);
});
