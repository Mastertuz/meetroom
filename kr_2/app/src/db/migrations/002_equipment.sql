-- 002: справочник оборудования и связь «комната — оборудование» (M:N).
-- Паттерн expand/contract: колонка rooms.has_projector остаётся для обратной совместимости
-- (стадия «expand»), приложение v2 её больше не читает; удаляется отдельной миграцией (стадия «contract»).

CREATE TABLE IF NOT EXISTS equipment (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    code       TEXT    NOT NULL UNIQUE CHECK (code GLOB '[a-z]*' AND code NOT GLOB '*[^a-z0-9_]*' AND length(code) BETWEEN 2 AND 30),
    name       TEXT    NOT NULL UNIQUE CHECK (length(name) BETWEEN 2 AND 60),
    created_at TEXT    NOT NULL DEFAULT (datetime('now', 'localtime'))
);

CREATE TABLE IF NOT EXISTS room_equipment (
    room_id      INTEGER NOT NULL REFERENCES rooms (id)     ON DELETE CASCADE,
    equipment_id INTEGER NOT NULL REFERENCES equipment (id) ON DELETE RESTRICT,
    quantity     INTEGER NOT NULL DEFAULT 1 CHECK (quantity BETWEEN 1 AND 100),
    PRIMARY KEY (room_id, equipment_id)
) WITHOUT ROWID;

-- Обратный поиск «в каких комнатах есть X»
CREATE INDEX IF NOT EXISTS idx_room_equipment_eq ON room_equipment (equipment_id, room_id);

INSERT OR IGNORE INTO equipment (code, name) VALUES
    ('projector',  'Проектор'),
    ('whiteboard', 'Маркерная доска'),
    ('vc',         'Видеоконференцсвязь'),
    ('screen',     'Большой экран'),
    ('phone',      'Конференц-телефон');

-- Перенос данных из старой колонки
INSERT OR IGNORE INTO room_equipment (room_id, equipment_id, quantity)
SELECT r.id, e.id, 1 FROM rooms r JOIN equipment e ON e.code = 'projector' WHERE r.has_projector = 1;
