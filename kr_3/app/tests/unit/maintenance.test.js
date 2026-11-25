'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { openDatabase, seed } = require('../../src/db');
const { backupTo, checkIntegrity, pruneBackups, runMaintenance } = require('../../src/db/maintenance');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'meetroom-bak-'));

describe('Резервное копирование и обслуживание', () => {
  it('горячая копия содержит те же данные и проходит проверку целостности', () => {
    const dir = tmp();
    const db = openDatabase(path.join(dir, 'main.db'));
    seed(db, { adminEmail: 'a@b.cc', adminPassword: 'Password1' });
    const file = backupTo(db, path.join(dir, 'backups'), new Date('2026-10-01T10:00:00Z'));
    assert.match(path.basename(file), /^meetroom-2026-10-01T10-00-00-000Z\.db$/);
    assert.deepEqual(checkIntegrity(file), { ok: true, problems: [] });
    const copy = new DatabaseSync(file, { readOnly: true });
    assert.equal(copy.prepare('SELECT COUNT(*) AS n FROM rooms').get().n, 4);
    copy.close();
    db.close();
    fs.rmSync(dir, { recursive: true });
  });

  it('повреждённый файл не проходит проверку', () => {
    const dir = tmp();
    const db = openDatabase(path.join(dir, 'main.db'));
    seed(db, { adminEmail: 'a@b.cc', adminPassword: 'Password1' });
    const file = backupTo(db, dir);
    db.close();
    const buf = fs.readFileSync(file);
    buf.fill(0xff, 4096, 8192); // портим страницы данных
    fs.writeFileSync(file, buf);
    let ok = true;
    try { ok = checkIntegrity(file).ok; } catch { ok = false; } // повреждение может проявиться и исключением
    assert.equal(ok, false);
    fs.rmSync(dir, { recursive: true });
  });

  it('ротация оставляет только последние N копий', () => {
    const dir = tmp();
    for (const d of ['01', '02', '03', '04']) fs.writeFileSync(path.join(dir, `meetroom-2026-10-${d}T00-00-00-000Z.db`), '');
    fs.writeFileSync(path.join(dir, 'чужой-файл.txt'), '');
    const removed = pruneBackups(dir, 2);
    assert.equal(removed.length, 2);
    assert.deepEqual(fs.readdirSync(dir).sort(), [
      'meetroom-2026-10-03T00-00-00-000Z.db', 'meetroom-2026-10-04T00-00-00-000Z.db', 'чужой-файл.txt']);
    fs.rmSync(dir, { recursive: true });
  });

  it('плановая очистка удаляет только устаревшее', () => {
    const db = openDatabase(':memory:');
    seed(db, { adminEmail: 'a@b.cc', adminPassword: 'Password1' });
    db.exec(`
      INSERT INTO audit_log (action, created_at) VALUES ('old', datetime('now','localtime','-200 days')), ('fresh', datetime('now','localtime','-1 day'));
      INSERT INTO idempotency_keys (user_id, key, request_hash, status_code, response, created_at)
        VALUES (1, 'old-key-12345', 'h', 201, '{}', datetime('now','localtime','-2 days')),
               (1, 'new-key-12345', 'h', 201, '{}', datetime('now','localtime'));
      INSERT INTO notifications (user_id, type, message, is_read, created_at) VALUES
        (1, 'booking_invited', 'старое прочитанное', 1, datetime('now','localtime','-40 days')),
        (1, 'booking_invited', 'старое непрочитанное', 0, datetime('now','localtime','-40 days')),
        (1, 'booking_invited', 'новое прочитанное', 1, datetime('now','localtime','-1 days'));
      INSERT INTO sessions (id, user_id, created_at, last_used_at, expires_at) VALUES
        ('00000000-0000-0000-0000-000000000001', 1, 1, 1, unixepoch() - 31 * 86400),
        ('00000000-0000-0000-0000-000000000002', 1, 1, 1, unixepoch() + 86400);
      INSERT INTO login_throttle (email_hash, fails, updated_at) VALUES ('${'a'.repeat(64)}', 3, unixepoch() - 90000), ('${'b'.repeat(64)}', 3, unixepoch());
      INSERT INTO activity_events (visitor, session, event, device, created_at) VALUES
        ('${'0'.repeat(16)}', '${'0'.repeat(16)}', 'view.rooms', 'desktop', datetime('now','localtime','-91 days')),
        ('${'0'.repeat(16)}', '${'0'.repeat(16)}', 'view.rooms', 'desktop', datetime('now','localtime'));`);
    const res = runMaintenance(db, { auditRetentionDays: 180, notificationRetentionDays: 30 });
    assert.deepEqual(res, { idempotencyKeys: 1, auditEvents: 1, notifications: 1, sessions: 1, loginThrottle: 1, activityEvents: 1 });
    assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM notifications WHERE message = 'старое непрочитанное'`).get().n, 1,
      'непрочитанные уведомления не удаляются никогда');
    db.close();
  });
});

describe('Возраст последней копии (метрика для алерта)', () => {
  const { newestBackupAgeSeconds } = require('../../src/db/maintenance');
  it('считает по самой свежей копии; без копий и без каталога — null', () => {
    const dir = tmp();
    assert.equal(newestBackupAgeSeconds(dir), null);
    assert.equal(newestBackupAgeSeconds(path.join(dir, 'нет-такого')), null);
    const f = path.join(dir, 'meetroom-2026-10-01T00-00-00-000Z.db');
    fs.writeFileSync(f, '');
    const mtime = fs.statSync(f).mtimeMs;
    assert.equal(newestBackupAgeSeconds(dir, mtime + 90_000), 90);
    fs.rmSync(dir, { recursive: true });
  });
});
