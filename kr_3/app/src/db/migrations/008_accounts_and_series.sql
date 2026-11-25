-- 008: сессии и refresh-токены, защита входа от перебора, блокировка учётных записей (ПР20, ПР22), серии броней (ПР18).

-- Блокировка учётной записи администратором и обезличивание по запросу пользователя
ALTER TABLE users ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1));
ALTER TABLE users ADD COLUMN password_changed_at TEXT;

-- Сессия = одно устройство пользователя. Время — секунды Unix (UTC): сроки не зависят от часового пояса сервера.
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
CREATE INDEX idx_sessions_user ON sessions (user_id, last_used_at) WHERE revoked_at IS NULL;
CREATE INDEX idx_sessions_expires ON sessions (expires_at);

-- Refresh-токены хранятся только как SHA-256: утечка файла БД не даёт войти в систему.
CREATE TABLE refresh_tokens (
    token_hash TEXT    PRIMARY KEY CHECK (length(token_hash) = 64),
    session_id TEXT    NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    used_at    INTEGER            -- токен одноразовый; повторное предъявление = признак кражи
) WITHOUT ROWID;
CREATE INDEX idx_refresh_session ON refresh_tokens (session_id);

-- Счётчик неудачных входов. Ключ — SHA-256 адреса, строка заводится и для несуществующих адресов,
-- поэтому блокировка не выдаёт, зарегистрирован ли адрес.
CREATE TABLE login_throttle (
    email_hash   TEXT    PRIMARY KEY CHECK (length(email_hash) = 64),
    fails        INTEGER NOT NULL DEFAULT 0 CHECK (fails >= 0),
    locked_until INTEGER NOT NULL DEFAULT 0,
    updated_at   INTEGER NOT NULL
) WITHOUT ROWID;

-- Еженедельные серии броней
CREATE TABLE booking_series (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id     INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    weeks       INTEGER NOT NULL CHECK (weeks BETWEEN 2 AND 5),
    created_at  TEXT    NOT NULL DEFAULT (datetime('now', 'localtime'))
);
ALTER TABLE bookings ADD COLUMN series_id INTEGER REFERENCES booking_series (id) ON DELETE SET NULL;
CREATE INDEX idx_bookings_series ON bookings (series_id, start_at) WHERE series_id IS NOT NULL;
