'use strict';

const pad = (n) => String(n).padStart(2, '0');

/** Date -> 'YYYY-MM-DD HH:MM' в локальном времени сервера (часовой пояс офиса). */
function formatLocal(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 'YYYY-MM-DD HH:MM' -> Date (локальное время). */
function parseLocal(str) {
  const [d, t] = str.split(' ');
  const [y, mo, day] = d.split('-').map(Number);
  const [h, mi] = t.split(':').map(Number);
  return new Date(y, mo - 1, day, h, mi);
}

const minutesOfDay = (str) => {
  const [h, m] = str.slice(11, 16).split(':').map(Number);
  return h * 60 + m;
};

const diffMinutes = (a, b) => Math.round((parseLocal(b) - parseLocal(a)) / 60000);

module.exports = { formatLocal, parseLocal, minutesOfDay, diffMinutes };
