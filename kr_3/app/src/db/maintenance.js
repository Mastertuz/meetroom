'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

/**
 * Горячая копия БД через VACUUM INTO: согласованный снимок без остановки приложения
 * (в отличие от копирования файла, который может быть записан посередине).
 * @returns {string} путь к созданной копии
 */
function backupTo(db, dir, now = new Date()) {
  fs.mkdirSync(dir, { recursive: true });
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  const target = path.join(dir, `meetroom-${stamp}.db`);
  db.prepare('VACUUM INTO ?').run(target);
  return target;
}

/** Проверка целостности файла БД (для копий и перед восстановлением). */
function checkIntegrity(file) {
  const copy = new DatabaseSync(file, { readOnly: true });
  try {
    const rows = copy.prepare('PRAGMA integrity_check').all();
    const fk = copy.prepare('PRAGMA foreign_key_check').all();
    const ok = rows.length === 1 && rows[0].integrity_check === 'ok' && fk.length === 0;
    return { ok, problems: ok ? [] : [...rows.map((r) => r.integrity_check), ...fk.map((r) => `FK: ${JSON.stringify(r)}`)] };
  } finally {
    copy.close();
  }
}

/** Возраст самой свежей копии в секундах; null, если копий нет или каталог недоступен. */
function newestBackupAgeSeconds(dir, now = Date.now()) {
  try {
    const times = fs.readdirSync(dir).filter((f) => /^meetroom-.*\.db$/.test(f))
      .map((f) => fs.statSync(path.join(dir, f)).mtimeMs);
    return times.length ? Math.round((now - Math.max(...times)) / 1000) : null;
  } catch {
    return null;
  }
}

/** Оставляет только `keep` последних копий. */
function pruneBackups(dir, keep) {
  const files = fs.readdirSync(dir).filter((f) => /^meetroom-.*\.db$/.test(f)).sort();
  const removed = files.slice(0, Math.max(0, files.length - keep));
  for (const f of removed) fs.rmSync(path.join(dir, f));
  return removed;
}

/**
 * Плановая очистка: устаревшие ключи идемпотентности и записи аудита, прочитанные уведомления.
 * Сроки хранения — в конфигурации (см. отчёт ПР9, раздел «Хранение данных»).
 */
function runMaintenance(db, { auditRetentionDays, notificationRetentionDays, activityRetentionDays = 90 }) {
  const del = (sql, ...args) => Number(db.prepare(sql).run(...args).changes);
  return {
    idempotencyKeys: del(`DELETE FROM idempotency_keys WHERE created_at < datetime('now', 'localtime', '-1 day')`),
    auditEvents: del(`DELETE FROM audit_log WHERE created_at < datetime('now', 'localtime', ?)`, `-${auditRetentionDays} days`),
    notifications: del(
      `DELETE FROM notifications WHERE is_read = 1 AND created_at < datetime('now', 'localtime', ?)`,
      `-${notificationRetentionDays} days`),
    // сессии хранятся ещё 30 дней после окончания (разбор инцидентов), refresh-токены удаляются каскадом
    sessions: del(`DELETE FROM sessions WHERE expires_at < unixepoch() - 30 * 86400 OR revoked_at < unixepoch() - 30 * 86400`),
    loginThrottle: del('DELETE FROM login_throttle WHERE updated_at < unixepoch() - 86400'),
    activityEvents: del(`DELETE FROM activity_events WHERE created_at < datetime('now', 'localtime', ?)`, `-${activityRetentionDays} days`),
  };
}

module.exports = { backupTo, checkIntegrity, pruneBackups, newestBackupAgeSeconds, runMaintenance };
