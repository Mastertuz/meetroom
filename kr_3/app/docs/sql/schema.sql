-- Создано автоматически: npm run schema:dump. Не редактировать.
-- Версия схемы 9: таблиц 17, индексов 16, представлений 1, триггеров 11.

CREATE TABLE activity_events (
    id         INTEGER PRIMARY KEY,
    visitor    TEXT    NOT NULL CHECK (length(visitor) = 16),
    session    TEXT    NOT NULL CHECK (length(session) = 16),
    event      TEXT    NOT NULL CHECK (length(event) BETWEEN 3 AND 40),
    device     TEXT    NOT NULL CHECK (device IN ('desktop', 'mobile', 'tablet', 'bot', 'unknown')),
    created_at TEXT    NOT NULL CHECK (created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9] [0-9][0-9]:[0-9][0-9]:[0-9][0-9]')
);

CREATE TABLE audit_log (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER REFERENCES users (id) ON DELETE SET NULL,
    action     TEXT    NOT NULL,        -- login, login_failed, booking_create, ...
    entity     TEXT,
    entity_id  INTEGER,
    ip         TEXT,
    created_at TEXT    NOT NULL DEFAULT (datetime('now', 'localtime'))
);

CREATE TABLE booking_participants (
    booking_id INTEGER NOT NULL REFERENCES bookings (id) ON DELETE CASCADE,
    user_id    INTEGER NOT NULL REFERENCES users (id)    ON DELETE CASCADE,
    PRIMARY KEY (booking_id, user_id)
) WITHOUT ROWID;

CREATE TABLE booking_series (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id     INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    weeks       INTEGER NOT NULL CHECK (weeks BETWEEN 2 AND 5),
    created_at  TEXT    NOT NULL DEFAULT (datetime('now', 'localtime'))
);

CREATE TABLE bookings (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    room_id    INTEGER NOT NULL REFERENCES rooms (id) ON DELETE RESTRICT,
    user_id    INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    title      TEXT    NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
    start_at   TEXT    NOT NULL CHECK (start_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9] [0-9][0-9]:[0-9][0-9]'),
    end_at     TEXT    NOT NULL CHECK (end_at   GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9] [0-9][0-9]:[0-9][0-9]'),
    status     TEXT    NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled')),
    created_at TEXT    NOT NULL DEFAULT (datetime('now', 'localtime')), series_id INTEGER REFERENCES booking_series (id) ON DELETE SET NULL,
    CHECK (end_at > start_at),
    CHECK (substr(start_at, 1, 10) = substr(end_at, 1, 10))  -- бронь в пределах одного дня
);

CREATE TABLE equipment (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    code       TEXT    NOT NULL UNIQUE CHECK (code GLOB '[a-z]*' AND code NOT GLOB '*[^a-z0-9_]*' AND length(code) BETWEEN 2 AND 30),
    name       TEXT    NOT NULL UNIQUE CHECK (length(name) BETWEEN 2 AND 60),
    created_at TEXT    NOT NULL DEFAULT (datetime('now', 'localtime'))
);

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

CREATE TABLE idempotency_keys (
    user_id      INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    key          TEXT    NOT NULL CHECK (length(key) BETWEEN 8 AND 100),
    request_hash TEXT    NOT NULL,
    status_code  INTEGER NOT NULL,
    response     TEXT    NOT NULL,
    created_at   TEXT    NOT NULL DEFAULT (datetime('now', 'localtime')),
    PRIMARY KEY (user_id, key)
) WITHOUT ROWID;

CREATE TABLE login_throttle (
    email_hash   TEXT    PRIMARY KEY CHECK (length(email_hash) = 64),
    fails        INTEGER NOT NULL DEFAULT 0 CHECK (fails >= 0),
    locked_until INTEGER NOT NULL DEFAULT 0,
    updated_at   INTEGER NOT NULL
) WITHOUT ROWID;

CREATE TABLE "notifications" (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL REFERENCES users (id)    ON DELETE CASCADE,
    booking_id INTEGER          REFERENCES bookings (id) ON DELETE SET NULL,
    type       TEXT    NOT NULL CHECK (type IN ('booking_invited', 'booking_cancelled', 'booking_rescheduled', 'feedback_reply')),
    message    TEXT    NOT NULL CHECK (length(message) BETWEEN 1 AND 300),
    is_read    INTEGER NOT NULL DEFAULT 0 CHECK (is_read IN (0, 1)),
    created_at TEXT    NOT NULL DEFAULT (datetime('now', 'localtime'))
);

CREATE TABLE refresh_tokens (
    token_hash TEXT    PRIMARY KEY CHECK (length(token_hash) = 64),
    session_id TEXT    NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    used_at    INTEGER            -- токен одноразовый; повторное предъявление = признак кражи
) WITHOUT ROWID;

CREATE TABLE room_equipment (
    room_id      INTEGER NOT NULL REFERENCES rooms (id)     ON DELETE CASCADE,
    equipment_id INTEGER NOT NULL REFERENCES equipment (id) ON DELETE RESTRICT,
    quantity     INTEGER NOT NULL DEFAULT 1 CHECK (quantity BETWEEN 1 AND 100),
    PRIMARY KEY (room_id, equipment_id)
) WITHOUT ROWID;

CREATE TABLE room_load (
    room_id         INTEGER PRIMARY KEY REFERENCES rooms (id) ON DELETE CASCADE,
    bookings_count  INTEGER NOT NULL DEFAULT 0,   -- активные брони
    booked_minutes  INTEGER NOT NULL DEFAULT 0,   -- суммарная длительность активных броней, минут
    cancelled_count INTEGER NOT NULL DEFAULT 0    -- отменённые брони
);

CREATE TABLE rooms (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    name          TEXT    NOT NULL UNIQUE CHECK (length(name) BETWEEN 2 AND 100),
    capacity      INTEGER NOT NULL CHECK (capacity BETWEEN 1 AND 500),
    floor         INTEGER NOT NULL CHECK (floor BETWEEN -5 AND 100),
    has_projector INTEGER NOT NULL DEFAULT 0 CHECK (has_projector IN (0, 1)),
    description   TEXT    NOT NULL DEFAULT '' CHECK (length(description) <= 500),
    is_active     INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),  -- мягкое удаление
    created_at    TEXT    NOT NULL DEFAULT (datetime('now', 'localtime'))
, version    INTEGER NOT NULL DEFAULT 1, updated_at TEXT);

CREATE TABLE schema_migrations (
    version    INTEGER PRIMARY KEY,
    name       TEXT NOT NULL,
    applied_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
  );

CREATE TABLE sessions (
    id            TEXT    PRIMARY KEY CHECK (length(id) = 36),
    user_id       INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    device        TEXT    NOT NULL DEFAULT 'unknown' CHECK (device IN ('desktop', 'mobile', 'tablet', 'bot', 'unknown')),
    browser       TEXT    NOT NULL DEFAULT '' CHECK (length(browser) <= 60),
    ip            TEXT,
    created_at    INTEGER NOT NULL,
    last_used_at  INTEGER NOT NULL,
    expires_at    INTEGER NOT NULL,
    revoked_at    INTEGER,
    revoke_reason TEXT CHECK (revoke_reason IN ('logout', 'logout_all', 'user', 'password', 'admin', 'reuse', 'deleted')),
    CHECK (expires_at > created_at),
    CHECK ((revoked_at IS NULL) = (revoke_reason IS NULL))
);

CREATE TABLE users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    email         TEXT    NOT NULL UNIQUE COLLATE NOCASE
                          CHECK (length(email) BETWEEN 5 AND 254 AND email LIKE '%_@_%._%'),
    name          TEXT    NOT NULL CHECK (length(name) BETWEEN 2 AND 100),
    password_hash TEXT    NOT NULL,              -- scrypt: "salt:hash" (hex)
    role          TEXT    NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
    created_at    TEXT    NOT NULL DEFAULT (datetime('now', 'localtime'))
, is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)), password_changed_at TEXT);

CREATE INDEX idx_activity_time_event ON activity_events (created_at, event);

CREATE INDEX idx_audit_created ON audit_log (created_at);

CREATE INDEX idx_bookings_room_time  ON bookings (room_id, start_at, end_at) WHERE status = 'active';

CREATE INDEX idx_bookings_series ON bookings (series_id, start_at) WHERE series_id IS NOT NULL;

CREATE INDEX idx_bookings_start_active ON bookings (start_at) WHERE status = 'active';

CREATE INDEX idx_bookings_user_start ON bookings (user_id, start_at);

CREATE INDEX idx_feedback_status ON feedback (status, id);

CREATE INDEX idx_feedback_user ON feedback (user_id, id);

CREATE INDEX idx_idempotency_created ON idempotency_keys (created_at);

CREATE INDEX idx_notifications_user ON notifications (user_id, is_read, id DESC);

CREATE INDEX idx_participants_user ON booking_participants (user_id, booking_id);

CREATE INDEX idx_refresh_session ON refresh_tokens (session_id);

CREATE INDEX idx_room_equipment_eq ON room_equipment (equipment_id, room_id);

CREATE INDEX idx_rooms_active_capacity ON rooms (is_active, capacity);

CREATE INDEX idx_sessions_expires ON sessions (expires_at);

CREATE INDEX idx_sessions_user ON sessions (user_id, last_used_at) WHERE revoked_at IS NULL;

CREATE VIEW v_room_load AS
SELECT r.id                              AS room_id,
       r.name                            AS room_name,
       COALESCE(l.bookings_count, 0)     AS bookings_count,
       COALESCE(l.booked_minutes, 0)     AS booked_minutes
FROM rooms r
LEFT JOIN room_load l ON l.room_id = r.id
WHERE r.is_active = 1;

CREATE TRIGGER trg_bookings_no_overlap_ins
BEFORE INSERT ON bookings
WHEN NEW.status = 'active'
BEGIN
    SELECT RAISE(ABORT, 'BOOKING_OVERLAP')
    WHERE EXISTS (
        SELECT 1 FROM bookings b
        WHERE b.room_id = NEW.room_id
          AND b.status = 'active'
          AND b.start_at >= substr(NEW.start_at, 1, 10)
          AND b.start_at < NEW.end_at
          AND b.end_at   > NEW.start_at
    );
END;

CREATE TRIGGER trg_bookings_no_overlap_upd
BEFORE UPDATE OF room_id, start_at, end_at, status ON bookings
WHEN NEW.status = 'active'
BEGIN
    SELECT RAISE(ABORT, 'BOOKING_OVERLAP')
    WHERE EXISTS (
        SELECT 1 FROM bookings b
        WHERE b.room_id = NEW.room_id
          AND b.id <> NEW.id
          AND b.status = 'active'
          AND b.start_at >= substr(NEW.start_at, 1, 10)
          AND b.start_at < NEW.end_at
          AND b.end_at   > NEW.start_at
    );
END;

CREATE TRIGGER trg_load_del_active AFTER DELETE ON bookings WHEN OLD.status = 'active'
BEGIN
    UPDATE room_load SET bookings_count = bookings_count - 1,
        booked_minutes = booked_minutes
          - ((CAST(substr(OLD.end_at, 12, 2) AS INTEGER) * 60 + CAST(substr(OLD.end_at, 15, 2) AS INTEGER))
           - (CAST(substr(OLD.start_at, 12, 2) AS INTEGER) * 60 + CAST(substr(OLD.start_at, 15, 2) AS INTEGER)))
    WHERE room_id = OLD.room_id;
END;

CREATE TRIGGER trg_load_del_cancelled AFTER DELETE ON bookings WHEN OLD.status = 'cancelled'
BEGIN
    UPDATE room_load SET cancelled_count = cancelled_count - 1 WHERE room_id = OLD.room_id;
END;

CREATE TRIGGER trg_load_ins_active AFTER INSERT ON bookings WHEN NEW.status = 'active'
BEGIN
    INSERT INTO room_load (room_id, bookings_count, booked_minutes) VALUES (NEW.room_id, 1,
        (CAST(substr(NEW.end_at, 12, 2) AS INTEGER) * 60 + CAST(substr(NEW.end_at, 15, 2) AS INTEGER))
      - (CAST(substr(NEW.start_at, 12, 2) AS INTEGER) * 60 + CAST(substr(NEW.start_at, 15, 2) AS INTEGER)))
    ON CONFLICT (room_id) DO UPDATE SET bookings_count = bookings_count + 1, booked_minutes = booked_minutes + excluded.booked_minutes;
END;

CREATE TRIGGER trg_load_ins_cancelled AFTER INSERT ON bookings WHEN NEW.status = 'cancelled'
BEGIN
    INSERT INTO room_load (room_id, cancelled_count) VALUES (NEW.room_id, 1)
    ON CONFLICT (room_id) DO UPDATE SET cancelled_count = cancelled_count + 1;
END;

CREATE TRIGGER trg_load_upd_new_active AFTER UPDATE OF room_id, start_at, end_at, status ON bookings WHEN NEW.status = 'active'
BEGIN
    INSERT INTO room_load (room_id, bookings_count, booked_minutes) VALUES (NEW.room_id, 1,
        (CAST(substr(NEW.end_at, 12, 2) AS INTEGER) * 60 + CAST(substr(NEW.end_at, 15, 2) AS INTEGER))
      - (CAST(substr(NEW.start_at, 12, 2) AS INTEGER) * 60 + CAST(substr(NEW.start_at, 15, 2) AS INTEGER)))
    ON CONFLICT (room_id) DO UPDATE SET bookings_count = bookings_count + 1, booked_minutes = booked_minutes + excluded.booked_minutes;
END;

CREATE TRIGGER trg_load_upd_new_cancelled AFTER UPDATE OF room_id, start_at, end_at, status ON bookings WHEN NEW.status = 'cancelled'
BEGIN
    INSERT INTO room_load (room_id, cancelled_count) VALUES (NEW.room_id, 1)
    ON CONFLICT (room_id) DO UPDATE SET cancelled_count = cancelled_count + 1;
END;

CREATE TRIGGER trg_load_upd_old_active AFTER UPDATE OF room_id, start_at, end_at, status ON bookings WHEN OLD.status = 'active'
BEGIN
    UPDATE room_load SET bookings_count = bookings_count - 1,
        booked_minutes = booked_minutes
          - ((CAST(substr(OLD.end_at, 12, 2) AS INTEGER) * 60 + CAST(substr(OLD.end_at, 15, 2) AS INTEGER))
           - (CAST(substr(OLD.start_at, 12, 2) AS INTEGER) * 60 + CAST(substr(OLD.start_at, 15, 2) AS INTEGER)))
    WHERE room_id = OLD.room_id;
END;

CREATE TRIGGER trg_load_upd_old_cancelled AFTER UPDATE OF room_id, start_at, end_at, status ON bookings WHEN OLD.status = 'cancelled'
BEGIN
    UPDATE room_load SET cancelled_count = cancelled_count - 1 WHERE room_id = OLD.room_id;
END;

CREATE TRIGGER trg_rooms_version
AFTER UPDATE OF name, capacity, floor, description, is_active ON rooms
BEGIN
    UPDATE rooms SET version = OLD.version + 1, updated_at = datetime('now', 'localtime') WHERE id = NEW.id;
END;
