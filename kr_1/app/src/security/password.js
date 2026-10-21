'use strict';

const crypto = require('node:crypto');
const { promisify } = require('node:util');

// Параметры scrypt (N=2^14, r=8, p=1) — рекомендуемый минимум OWASP для интерактивного входа
const KEY_LEN = 64;
const SCRYPT_OPTS = { N: 16384, r: 8, p: 1 };
const scrypt = promisify(crypto.scrypt);

// Асинхронный scrypt выполняется в пуле потоков libuv и не блокирует event loop:
// нагрузочный тест показал, что scryptSync при массовых входах замедлял ВСЕ запросы.

/** Хэширует пароль с уникальной случайной солью. Формат: "salt:hash" (hex). */
async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = await scrypt(password, salt, KEY_LEN, SCRYPT_OPTS);
  return `${salt.toString('hex')}:${hash.toString('hex')}`;
}

/** Синхронный вариант — только для начальной инициализации (seed), не для обработки запросов. */
function hashPasswordSync(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, KEY_LEN, SCRYPT_OPTS);
  return `${salt.toString('hex')}:${hash.toString('hex')}`;
}

/** Проверяет пароль сравнением за постоянное время (защита от timing-атак). */
async function verifyPassword(password, stored) {
  const [saltHex, hashHex] = String(stored).split(':');
  if (!saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, 'hex');
  const actual = await scrypt(password, Buffer.from(saltHex, 'hex'), expected.length, SCRYPT_OPTS);
  return crypto.timingSafeEqual(expected, actual);
}

module.exports = { hashPassword, hashPasswordSync, verifyPassword };
