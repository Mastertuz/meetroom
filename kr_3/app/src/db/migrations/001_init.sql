-- Схема БД системы бронирования переговорных комнат «MeetRoom»
-- СУБД: SQLite 3 (встроенный модуль node:sqlite). Схема приведена к 3НФ.
-- Время хранится в локальном времени офиса в формате 'YYYY-MM-DD HH:MM',
-- что позволяет сравнивать значения как строки и использовать индексы.

PRAGMA foreign_keys = ON;

-- Пользователи системы
CREATE TABLE IF NOT EXISTS users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    email         TEXT    NOT NULL UNIQUE COLLATE NOCASE
                          CHECK (length(email) BETWEEN 5 AND 254 AND email LIKE '%_@_%._%'),
    name          TEXT    NOT NULL CHECK (length(name) BETWEEN 2 AND 100),
    password_hash TEXT    NOT NULL,              -- scrypt: "salt:hash" (hex)
    role          TEXT    NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
    created_at    TEXT    NOT NULL DEFAULT (datetime('now', 'localtime'))
);

-- Переговорные комнаты
CREATE TABLE IF NOT EXISTS rooms (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    name          TEXT    NOT NULL UNIQUE CHECK (length(name) BETWEEN 2 AND 100),
    capacity      INTEGER NOT NULL CHECK (capacity BETWEEN 1 AND 500),
    floor         INTEGER NOT NULL CHECK (floor BETWEEN -5 AND 100),
    has_projector INTEGER NOT NULL DEFAULT 0 CHECK (has_projector IN (0, 1)),
    description   TEXT    NOT NULL DEFAULT '' CHECK (length(description) <= 500),
    is_active     INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),  -- мягкое удаление
    created_at    TEXT    NOT NULL DEFAULT (datetime('now', 'localtime'))
);

-- Бронирования
CREATE TABLE IF NOT EXISTS bookings (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    room_id    INTEGER NOT NULL REFERENCES rooms (id) ON DELETE RESTRICT,
    user_id    INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    title      TEXT    NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
    start_at   TEXT    NOT NULL CHECK (start_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9] [0-9][0-9]:[0-9][0-9]'),
    end_at     TEXT    NOT NULL CHECK (end_at   GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9] [0-9][0-9]:[0-9][0-9]'),
    status     TEXT    NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled')),
    created_at TEXT    NOT NULL DEFAULT (datetime('now', 'localtime')),
    CHECK (end_at > start_at),
    CHECK (substr(start_at, 1, 10) = substr(end_at, 1, 10))  -- бронь в пределах одного дня
);

-- Журнал аудита действий (безопасность, расследование инцидентов)
CREATE TABLE IF NOT EXISTS audit_log (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER REFERENCES users (id) ON DELETE SET NULL,
    action     TEXT    NOT NULL,        -- login, login_failed, booking_create, ...
    entity     TEXT,
    entity_id  INTEGER,
    ip         TEXT,
    created_at TEXT    NOT NULL DEFAULT (datetime('now', 'localtime'))
);

-- ---------- Индексы ----------
-- Главный запрос системы: «есть ли пересечение по комнате в интервале»
CREATE INDEX IF NOT EXISTS idx_bookings_room_time  ON bookings (room_id, start_at, end_at) WHERE status = 'active';
-- «Мои бронирования»
CREATE INDEX IF NOT EXISTS idx_bookings_user_start ON bookings (user_id, start_at);
-- Фильтр комнат по вместимости
CREATE INDEX IF NOT EXISTS idx_rooms_active_capacity ON rooms (is_active, capacity);
CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_log (created_at);

-- ---------- Триггеры (защита целостности на уровне БД) ----------
-- Запрет пересекающихся активных бронирований одной комнаты,
-- даже если запись идёт в обход приложения.
CREATE TRIGGER IF NOT EXISTS trg_bookings_no_overlap_ins
BEFORE INSERT ON bookings
WHEN NEW.status = 'active'
BEGIN
    SELECT RAISE(ABORT, 'BOOKING_OVERLAP')
    WHERE EXISTS (
        SELECT 1 FROM bookings b
        WHERE b.room_id = NEW.room_id
          AND b.status = 'active'
          AND b.start_at < NEW.end_at
          AND b.end_at   > NEW.start_at
    );
END;

CREATE TRIGGER IF NOT EXISTS trg_bookings_no_overlap_upd
BEFORE UPDATE OF room_id, start_at, end_at, status ON bookings
WHEN NEW.status = 'active'
BEGIN
    SELECT RAISE(ABORT, 'BOOKING_OVERLAP')
    WHERE EXISTS (
        SELECT 1 FROM bookings b
        WHERE b.room_id = NEW.room_id
          AND b.id <> NEW.id
          AND b.status = 'active'
          AND b.start_at < NEW.end_at
          AND b.end_at   > NEW.start_at
    );
END;

-- ---------- Представления (агрегирование для отчётов) ----------
-- Загрузка комнат: количество активных броней и суммарные минуты.
CREATE VIEW IF NOT EXISTS v_room_load AS
SELECT r.id                          AS room_id,
       r.name                        AS room_name,
       COUNT(b.id)                   AS bookings_count,
       CAST(ROUND(COALESCE(SUM((julianday(b.end_at) - julianday(b.start_at)) * 24 * 60), 0)) AS INTEGER) AS booked_minutes
FROM rooms r
LEFT JOIN bookings b ON b.room_id = r.id AND b.status = 'active'
WHERE r.is_active = 1
GROUP BY r.id, r.name;
