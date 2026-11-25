-- 005: версия строки для оптимистической блокировки (If-Match / ETag) и время изменения.
ALTER TABLE rooms ADD COLUMN version    INTEGER NOT NULL DEFAULT 1;
ALTER TABLE rooms ADD COLUMN updated_at TEXT;

-- Версию увеличивает сама БД: клиент или приложение не могут «забыть» это сделать.
CREATE TRIGGER IF NOT EXISTS trg_rooms_version
AFTER UPDATE OF name, capacity, floor, description, is_active ON rooms
BEGIN
    UPDATE rooms SET version = OLD.version + 1, updated_at = datetime('now', 'localtime') WHERE id = NEW.id;
END;
