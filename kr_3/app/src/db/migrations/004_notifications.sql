-- 004: внутренние уведомления. Записываются в той же транзакции, что и изменение брони
-- (схема «transactional outbox»): уведомление не потеряется и не появится без события.
CREATE TABLE IF NOT EXISTS notifications (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL REFERENCES users (id)    ON DELETE CASCADE,
    booking_id INTEGER          REFERENCES bookings (id) ON DELETE SET NULL,
    type       TEXT    NOT NULL CHECK (type IN ('booking_invited', 'booking_cancelled', 'booking_rescheduled')),
    message    TEXT    NOT NULL CHECK (length(message) BETWEEN 1 AND 300),
    is_read    INTEGER NOT NULL DEFAULT 0 CHECK (is_read IN (0, 1)),
    created_at TEXT    NOT NULL DEFAULT (datetime('now', 'localtime'))
);

-- Лента пользователя и счётчик непрочитанных
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications (user_id, is_read, id DESC);
