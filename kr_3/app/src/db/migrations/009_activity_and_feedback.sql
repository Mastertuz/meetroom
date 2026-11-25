-- 009: активность пользователей и обратная связь (ПР29–30).

-- События активности. Прямых персональных данных нет: вместо id пользователя — псевдоним (HMAC, меняется каждый месяц),
-- вместо User-Agent — класс устройства. Срок хранения ограничен (ACTIVITY_RETENTION_DAYS).
CREATE TABLE activity_events (
    id         INTEGER PRIMARY KEY,
    visitor    TEXT    NOT NULL CHECK (length(visitor) = 16),
    session    TEXT    NOT NULL CHECK (length(session) = 16),
    event      TEXT    NOT NULL CHECK (length(event) BETWEEN 3 AND 40),
    device     TEXT    NOT NULL CHECK (device IN ('desktop', 'mobile', 'tablet', 'bot', 'unknown')),
    created_at TEXT    NOT NULL CHECK (created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9] [0-9][0-9]:[0-9][0-9]:[0-9][0-9]')
);
-- отчёт строится за период; (created_at, event) покрывает и фильтр по дате, и разбивку по событиям
CREATE INDEX idx_activity_time_event ON activity_events (created_at, event);

CREATE TABLE feedback (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER REFERENCES users (id) ON DELETE SET NULL,
    rating     INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
    category   TEXT    NOT NULL CHECK (category IN ('bug', 'idea', 'usability', 'other')),
    message    TEXT    NOT NULL CHECK (length(message) BETWEEN 5 AND 1000),
    status     TEXT    NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'in_progress', 'done', 'rejected')),
    reply      TEXT    CHECK (length(reply) <= 1000),
    created_at TEXT    NOT NULL DEFAULT (datetime('now', 'localtime')),
    handled_at TEXT
);
CREATE INDEX idx_feedback_status ON feedback (status, id);
CREATE INDEX idx_feedback_user ON feedback (user_id, id);

-- Новый тип уведомления «ответ на отзыв». CHECK в SQLite не изменяется на месте: таблица пересоздаётся с переносом данных.
CREATE TABLE notifications_new (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL REFERENCES users (id)    ON DELETE CASCADE,
    booking_id INTEGER          REFERENCES bookings (id) ON DELETE SET NULL,
    type       TEXT    NOT NULL CHECK (type IN ('booking_invited', 'booking_cancelled', 'booking_rescheduled', 'feedback_reply')),
    message    TEXT    NOT NULL CHECK (length(message) BETWEEN 1 AND 300),
    is_read    INTEGER NOT NULL DEFAULT 0 CHECK (is_read IN (0, 1)),
    created_at TEXT    NOT NULL DEFAULT (datetime('now', 'localtime'))
);
INSERT INTO notifications_new (id, user_id, booking_id, type, message, is_read, created_at)
    SELECT id, user_id, booking_id, type, message, is_read, created_at FROM notifications;
DROP TABLE notifications;
ALTER TABLE notifications_new RENAME TO notifications;
CREATE INDEX idx_notifications_user ON notifications (user_id, is_read, id DESC);
