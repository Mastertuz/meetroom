-- 006: ключи идемпотентности. Повтор POST с тем же Idempotency-Key возвращает сохранённый ответ
-- вместо создания второй брони (клиент мог не получить ответ из-за обрыва сети).
CREATE TABLE IF NOT EXISTS idempotency_keys (
    user_id      INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    key          TEXT    NOT NULL CHECK (length(key) BETWEEN 8 AND 100),
    request_hash TEXT    NOT NULL,
    status_code  INTEGER NOT NULL,
    response     TEXT    NOT NULL,
    created_at   TEXT    NOT NULL DEFAULT (datetime('now', 'localtime')),
    PRIMARY KEY (user_id, key)
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_idempotency_created ON idempotency_keys (created_at);
