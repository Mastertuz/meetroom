'use strict';

/**
 * Структурированный журнал: одна строка JSON на событие, уровни debug < info < warn < error.
 * Значения полей с секретами заменяются на [скрыто], чтобы токены и пароли не попали в хранилище журналов.
 */
const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, silent: 99 };
const SECRET = /pass(word)?|token|secret|authorization|cookie/i;

function redact(value, depth = 0) {
  if (value === null || typeof value !== 'object' || depth > 4) return value;
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, SECRET.test(k) ? '[скрыто]' : redact(v, depth + 1)]));
}

function createLogger({ level = 'info', write = (line) => process.stdout.write(`${line}\n`), base = {} } = {}) {
  const min = LEVELS[level] ?? LEVELS.info;
  const log = (lvl) => (msg, fields = {}) => {
    if (LEVELS[lvl] < min) return;
    write(JSON.stringify({ t: new Date().toISOString(), level: lvl, msg, ...base, ...redact(fields) }));
  };
  return { debug: log('debug'), info: log('info'), warn: log('warn'), error: log('error') };
}

module.exports = { createLogger, redact };
