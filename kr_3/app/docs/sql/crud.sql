-- Основные операции над данными (ПР17). Каждый блок «-- @имя» выполняется тестом tests/unit/schema.test.js
-- на пустой базе со схемой текущей версии; параметры подставлены значениями, чтобы скрипт запускался и вручную:
--   sqlite3 demo.db < docs/sql/crud.sql

-- @create_user
INSERT INTO users (email, name, password_hash) VALUES ('anna@corp.ru', 'Анна Смирнова', 'соль:хэш'), ('boris@corp.ru', 'Борис Кузнецов', 'соль:хэш');

-- @create_room
INSERT INTO rooms (name, capacity, floor, description) VALUES ('Альфа', 4, 2, 'Созвоны'), ('Бета', 8, 2, 'Проектор'), ('Гамма', 12, 3, 'Большой экран');

-- @create_room_equipment
INSERT INTO room_equipment (room_id, equipment_id, quantity)
SELECT r.id, e.id, 1 FROM rooms r JOIN equipment e ON e.code IN ('projector', 'whiteboard') WHERE r.name = 'Бета';

-- @create_booking
INSERT INTO bookings (room_id, user_id, title, start_at, end_at) VALUES
  (2, 1, 'Планёрка', '2026-12-01 10:00', '2026-12-01 11:00'),
  (2, 2, 'Ретроспектива', '2026-12-01 12:00', '2026-12-01 13:30'),
  (3, 1, 'Демо заказчику', '2026-12-02 09:00', '2026-12-02 10:00');

-- @create_participant
INSERT INTO booking_participants (booking_id, user_id) VALUES (1, 2);

-- @read_free_rooms
SELECT r.id, r.name, r.capacity FROM rooms r
WHERE r.is_active = 1 AND r.capacity >= 4
  AND NOT EXISTS (SELECT 1 FROM bookings b WHERE b.room_id = r.id AND b.status = 'active'
                  AND b.start_at >= '2026-12-01' AND b.start_at < '2026-12-01 11:00' AND b.end_at > '2026-12-01 10:00')
ORDER BY r.capacity;

-- @read_schedule
SELECT b.title, substr(b.start_at, 12) AS начало, substr(b.end_at, 12) AS конец, u.name AS организатор
FROM bookings b JOIN users u ON u.id = b.user_id
WHERE b.room_id = 2 AND b.status = 'active' AND b.start_at >= '2026-12-01 00:00' AND b.start_at < '2026-12-01 24:00'
ORDER BY b.start_at;

-- @read_my_bookings
SELECT r.name, b.title, b.start_at FROM bookings b JOIN rooms r ON r.id = b.room_id
WHERE b.user_id = 1 AND b.status = 'active' AND b.start_at >= '2026-12-01' ORDER BY b.start_at;

-- @read_room_load
SELECT room_name, bookings_count, booked_minutes FROM v_room_load ORDER BY booked_minutes DESC;

-- @update_booking
UPDATE bookings SET start_at = '2026-12-01 14:00', end_at = '2026-12-01 15:00' WHERE id = 1;

-- @update_room
UPDATE rooms SET capacity = 10 WHERE id = 2;

-- @delete_booking_soft
UPDATE bookings SET status = 'cancelled' WHERE id = 2 AND status = 'active';

-- @delete_room_soft
UPDATE rooms SET is_active = 0 WHERE id = 1;

-- @delete_participant
DELETE FROM booking_participants WHERE booking_id = 1 AND user_id = 2;
