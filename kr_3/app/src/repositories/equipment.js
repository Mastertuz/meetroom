'use strict';

module.exports = function equipmentRepository({ prep }) {
  return {
    list: () => prep(`
      SELECT e.id, e.code, e.name,
             (SELECT COUNT(*) FROM room_equipment re JOIN rooms r ON r.id = re.room_id
               WHERE re.equipment_id = e.id AND r.is_active = 1) AS rooms_count
      FROM equipment e ORDER BY e.name`).all()
      .map((e) => ({ id: e.id, code: e.code, name: e.name, roomsCount: e.rooms_count })),
    idsByCode: () => new Map(prep('SELECT id, code FROM equipment').all().map((e) => [e.code, e.id])),
    insert: (code, name) => Number(prep('INSERT INTO equipment (code, name) VALUES (?, ?)').run(code, name).lastInsertRowid),
    remove: (id) => Number(prep('DELETE FROM equipment WHERE id = ?').run(id).changes),
  };
};
