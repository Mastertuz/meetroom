-- 007: оптимизация производительности (ПР17).
--
-- 1. Проверка пересечений броней (триггеры): ограничиваем диапазон сканирования индекса.
--    Бронь всегда укладывается в один день (CHECK substr(start_at,1,10) = substr(end_at,1,10)), поэтому пересекающаяся
--    бронь не может начаться раньше 00:00 дня начала новой. Нижняя граница «start_at >= день» сокращает просмотр
--    индекса с ВСЕЙ истории комнаты до броней одного дня: время проверки перестаёт расти вместе с объёмом данных.
-- 2. Предстоящие брони: частичный индекс по start_at позволяет выбирать будущие брони без просмотра истории
--    (используется списком приглашений: «мои брони» обходятся индексом (user_id, start_at) с нижней границей).
-- 3. Предагрегация загрузки комнат (room_load): счётчики поддерживаются триггерами, поэтому статистика администратора
--    читает несколько десятков строк, а не весь миллион броней.

-- ---------- 1. Триггеры проверки пересечений ----------
DROP TRIGGER IF EXISTS trg_bookings_no_overlap_ins;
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

DROP TRIGGER IF EXISTS trg_bookings_no_overlap_upd;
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

-- ---------- 2. Индекс предстоящих броней ----------
CREATE INDEX IF NOT EXISTS idx_bookings_start_active ON bookings (start_at) WHERE status = 'active';

-- ---------- 3. Предагрегация загрузки комнат ----------
CREATE TABLE IF NOT EXISTS room_load (
    room_id         INTEGER PRIMARY KEY REFERENCES rooms (id) ON DELETE CASCADE,
    bookings_count  INTEGER NOT NULL DEFAULT 0,   -- активные брони
    booked_minutes  INTEGER NOT NULL DEFAULT 0,   -- суммарная длительность активных броней, минут
    cancelled_count INTEGER NOT NULL DEFAULT 0    -- отменённые брони
);

-- Начальное заполнение по существующим данным (однократно, при применении миграции).
-- Минуты считаются целочисленной арифметикой по «ЧЧ:ММ» — формат времени фиксирован CHECK-ограничением.
INSERT OR REPLACE INTO room_load (room_id, bookings_count, booked_minutes, cancelled_count)
SELECT room_id,
       SUM(status = 'active'),
       COALESCE(SUM(CASE WHEN status = 'active' THEN
           (CAST(substr(end_at, 12, 2) AS INTEGER) * 60 + CAST(substr(end_at, 15, 2) AS INTEGER))
         - (CAST(substr(start_at, 12, 2) AS INTEGER) * 60 + CAST(substr(start_at, 15, 2) AS INTEGER)) END), 0),
       SUM(status = 'cancelled')
FROM bookings GROUP BY room_id;

-- Поддержка счётчиков. Изменение брони = «вычесть старую запись, прибавить новую» (операции коммутативны).
CREATE TRIGGER IF NOT EXISTS trg_load_ins_active AFTER INSERT ON bookings WHEN NEW.status = 'active'
BEGIN
    INSERT INTO room_load (room_id, bookings_count, booked_minutes) VALUES (NEW.room_id, 1,
        (CAST(substr(NEW.end_at, 12, 2) AS INTEGER) * 60 + CAST(substr(NEW.end_at, 15, 2) AS INTEGER))
      - (CAST(substr(NEW.start_at, 12, 2) AS INTEGER) * 60 + CAST(substr(NEW.start_at, 15, 2) AS INTEGER)))
    ON CONFLICT (room_id) DO UPDATE SET bookings_count = bookings_count + 1, booked_minutes = booked_minutes + excluded.booked_minutes;
END;

CREATE TRIGGER IF NOT EXISTS trg_load_ins_cancelled AFTER INSERT ON bookings WHEN NEW.status = 'cancelled'
BEGIN
    INSERT INTO room_load (room_id, cancelled_count) VALUES (NEW.room_id, 1)
    ON CONFLICT (room_id) DO UPDATE SET cancelled_count = cancelled_count + 1;
END;

CREATE TRIGGER IF NOT EXISTS trg_load_del_active AFTER DELETE ON bookings WHEN OLD.status = 'active'
BEGIN
    UPDATE room_load SET bookings_count = bookings_count - 1,
        booked_minutes = booked_minutes
          - ((CAST(substr(OLD.end_at, 12, 2) AS INTEGER) * 60 + CAST(substr(OLD.end_at, 15, 2) AS INTEGER))
           - (CAST(substr(OLD.start_at, 12, 2) AS INTEGER) * 60 + CAST(substr(OLD.start_at, 15, 2) AS INTEGER)))
    WHERE room_id = OLD.room_id;
END;

CREATE TRIGGER IF NOT EXISTS trg_load_del_cancelled AFTER DELETE ON bookings WHEN OLD.status = 'cancelled'
BEGIN
    UPDATE room_load SET cancelled_count = cancelled_count - 1 WHERE room_id = OLD.room_id;
END;

CREATE TRIGGER IF NOT EXISTS trg_load_upd_old_active AFTER UPDATE OF room_id, start_at, end_at, status ON bookings WHEN OLD.status = 'active'
BEGIN
    UPDATE room_load SET bookings_count = bookings_count - 1,
        booked_minutes = booked_minutes
          - ((CAST(substr(OLD.end_at, 12, 2) AS INTEGER) * 60 + CAST(substr(OLD.end_at, 15, 2) AS INTEGER))
           - (CAST(substr(OLD.start_at, 12, 2) AS INTEGER) * 60 + CAST(substr(OLD.start_at, 15, 2) AS INTEGER)))
    WHERE room_id = OLD.room_id;
END;

CREATE TRIGGER IF NOT EXISTS trg_load_upd_old_cancelled AFTER UPDATE OF room_id, start_at, end_at, status ON bookings WHEN OLD.status = 'cancelled'
BEGIN
    UPDATE room_load SET cancelled_count = cancelled_count - 1 WHERE room_id = OLD.room_id;
END;

CREATE TRIGGER IF NOT EXISTS trg_load_upd_new_active AFTER UPDATE OF room_id, start_at, end_at, status ON bookings WHEN NEW.status = 'active'
BEGIN
    INSERT INTO room_load (room_id, bookings_count, booked_minutes) VALUES (NEW.room_id, 1,
        (CAST(substr(NEW.end_at, 12, 2) AS INTEGER) * 60 + CAST(substr(NEW.end_at, 15, 2) AS INTEGER))
      - (CAST(substr(NEW.start_at, 12, 2) AS INTEGER) * 60 + CAST(substr(NEW.start_at, 15, 2) AS INTEGER)))
    ON CONFLICT (room_id) DO UPDATE SET bookings_count = bookings_count + 1, booked_minutes = booked_minutes + excluded.booked_minutes;
END;

CREATE TRIGGER IF NOT EXISTS trg_load_upd_new_cancelled AFTER UPDATE OF room_id, start_at, end_at, status ON bookings WHEN NEW.status = 'cancelled'
BEGIN
    INSERT INTO room_load (room_id, cancelled_count) VALUES (NEW.room_id, 1)
    ON CONFLICT (room_id) DO UPDATE SET cancelled_count = cancelled_count + 1;
END;

-- Представление сохраняет прежние имена столбцов (совместимость с кодом версии 2.0), но читает предагрегат.
DROP VIEW IF EXISTS v_room_load;
CREATE VIEW v_room_load AS
SELECT r.id                              AS room_id,
       r.name                            AS room_name,
       COALESCE(l.bookings_count, 0)     AS bookings_count,
       COALESCE(l.booked_minutes, 0)     AS booked_minutes
FROM rooms r
LEFT JOIN room_load l ON l.room_id = r.id
WHERE r.is_active = 1;
