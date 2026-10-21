'use strict';

const { badRequest } = require('./errors');

// Валидация входных данных «белым списком»: принимаем только ожидаемые поля и форматы.

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATETIME_RE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function requireString(value, field, { min = 1, max = 200 } = {}) {
  if (typeof value !== 'string') throw badRequest(`Поле «${field}» должно быть строкой`);
  const v = value.trim();
  if (v.length < min || v.length > max) {
    throw badRequest(`Длина поля «${field}» должна быть от ${min} до ${max} символов`);
  }
  return v;
}

function requireEmail(value) {
  const v = requireString(value, 'email', { min: 5, max: 254 }).toLowerCase();
  if (!EMAIL_RE.test(v)) throw badRequest('Некорректный email');
  return v;
}

function requirePassword(value) {
  if (typeof value !== 'string' || value.length < 8 || value.length > 128) {
    throw badRequest('Пароль должен содержать от 8 до 128 символов');
  }
  if (!/[A-Za-zА-Яа-я]/.test(value) || !/\d/.test(value)) {
    throw badRequest('Пароль должен содержать буквы и цифры');
  }
  return value;
}

function requireInt(value, field, { min = -Infinity, max = Infinity } = {}) {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (!Number.isInteger(n) || n < min || n > max) {
    throw badRequest(`Поле «${field}» должно быть целым числом от ${min} до ${max}`);
  }
  return n;
}

function optionalInt(value, field, range) {
  return value === undefined || value === null || value === '' ? undefined : requireInt(value, field, range);
}

function requireBool(value, field) {
  if (typeof value !== 'boolean') throw badRequest(`Поле «${field}» должно быть true/false`);
  return value;
}

/** Приводит 'YYYY-MM-DDTHH:MM' / 'YYYY-MM-DD HH:MM' к 'YYYY-MM-DD HH:MM' с проверкой календаря. */
function requireDateTime(value, field) {
  const m = typeof value === 'string' ? DATETIME_RE.exec(value.trim()) : null;
  if (!m) throw badRequest(`Поле «${field}» должно быть в формате YYYY-MM-DDTHH:MM`);
  const [, y, mo, d, h, mi] = m.map(Number);
  const date = new Date(y, mo - 1, d, h, mi);
  if (date.getFullYear() !== y || date.getMonth() !== mo - 1 || date.getDate() !== d || h > 23 || mi > 59) {
    throw badRequest(`Поле «${field}» содержит несуществующую дату или время`);
  }
  return `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}`;
}

function requireDate(value, field) {
  if (typeof value !== 'string' || !DATE_RE.test(value)) {
    throw badRequest(`Поле «${field}» должно быть в формате YYYY-MM-DD`);
  }
  requireDateTime(`${value} 00:00`, field);
  return value;
}

module.exports = {
  requireString, requireEmail, requirePassword, requireInt, optionalInt,
  requireBool, requireDateTime, requireDate,
};
