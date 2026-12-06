'use strict';

module.exports = function roomsRepository({ prep }) {
  return {
    row: (id) => prep('SELECT * FROM rooms WHERE id = ?').get(id),
    active: (id) => prep('SELECT id, name, capacity FROM rooms WHERE id = ? AND is_active = 1').get(id),
    equipmentOf: (id) => prep(`
      SELECT e.code, e.name, re.quantity FROM room_equipment re JOIN equipment e ON e.id = re.equipment_id
      WHERE re.room_id = ? ORDER BY e.name`).all(id),
    /** Оборудование для набора комнат одним запросом (без N+1). */
    equipmentFor(roomIds) {
      const map = new Map(roomIds.map((id) => [id, []]));
      if (roomIds.length === 0) return map;
      const rows = prep(`
        SELECT re.room_id, e.code, e.name, re.quantity
        FROM room_equipment re JOIN equipment e ON e.id = re.equipment_id
        WHERE re.room_id IN (${roomIds.map(() => '?').join(',')}) ORDER BY e.name`).all(...roomIds);
      for (const r of rows) map.get(r.room_id).push({ code: r.code, name: r.name, quantity: r.quantity });
      return map;
    },
    /** Поиск по фильтру { minCapacity, floor, q, codes, from, to }; orderBy собран по белому списку (http.parseSort). */
    search(filter, orderBy, limit, offset) {
      const where = ['r.is_active = 1', 'r.capacity >= ?'];
      const params = [filter.minCapacity];
      if (filter.floor !== undefined) { where.push('r.floor = ?'); params.push(filter.floor); }
      if (filter.q) {
        // экранируем спецсимволы LIKE, иначе «%» и «_» в запросе работали бы как шаблоны
        // ищем по названию, описанию и названиям оборудования: «проектор» находит все комнаты с проектором
        where.push(`(ulower(r.name) LIKE ? ESCAPE '\\' OR ulower(r.description) LIKE ? ESCAPE '\\'
                     OR EXISTS (SELECT 1 FROM room_equipment re JOIN equipment e ON e.id = re.equipment_id
                                WHERE re.room_id = r.id AND ulower(e.name) LIKE ? ESCAPE '\\'))`);
        const like = `%${filter.q.toLowerCase().replace(/[\\%_]/g, '\\$&')}%`;
        params.push(like, like, like);
      }
      if (filter.codes.length) {
        where.push(`(SELECT COUNT(*) FROM room_equipment re JOIN equipment e ON e.id = re.equipment_id
                     WHERE re.room_id = r.id AND e.code IN (${filter.codes.map(() => '?').join(',')})) = ?`);
        params.push(...filter.codes, filter.codes.length);
      }
      if (filter.from) {
        // свободные комнаты: нет активной брони, пересекающейся с [from, to). «start_at >= начало дня from»: бронь не выходит
        // за сутки, поэтому пересекающаяся не может начаться раньше (без границы индекс читался от начала истории комнаты)
        where.push(`NOT EXISTS (SELECT 1 FROM bookings b WHERE b.room_id = r.id AND b.status = 'active'
                                AND b.start_at >= ? AND b.start_at < ? AND b.end_at > ?)`);
        params.push(filter.from.slice(0, 10), filter.to, filter.from);
      }
      const sql = where.join(' AND ');
      return {
        total: prep(`SELECT COUNT(*) AS n FROM rooms r WHERE ${sql}`).get(...params).n,
        rows: prep(`SELECT r.* FROM rooms r WHERE ${sql} ORDER BY ${orderBy} LIMIT ? OFFSET ?`).all(...params, limit, offset),
      };
    },
    insert: (r) => Number(prep('INSERT INTO rooms (name, capacity, floor, has_projector, description) VALUES (?, ?, ?, 0, ?)')
      .run(r.name, r.capacity, r.floor, r.description ?? '').lastInsertRowid),
    /** Имена колонок — ключи объекта, который собирает валидатор по белому списку; значения — только параметрами. */
    update(id, fields) {
      const allowed = ['name', 'capacity', 'floor', 'description'];
      const cols = Object.keys(fields);
      if (cols.some((c) => !allowed.includes(c))) throw new Error('Недопустимое имя столбца');
      prep(`UPDATE rooms SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`).run(...cols.map((c) => fields[c]), id);
    },
    setEquipment(id, items) {
      prep('DELETE FROM room_equipment WHERE room_id = ?').run(id);
      for (const [eqId, qty] of items) prep('INSERT INTO room_equipment (room_id, equipment_id, quantity) VALUES (?, ?, ?)').run(id, eqId, qty);
    },
    touch: (id) => prep(`UPDATE rooms SET version = version + 1, updated_at = datetime('now', 'localtime') WHERE id = ?`).run(id),
    deactivate: (id) => Number(prep('UPDATE rooms SET is_active = 0 WHERE id = ? AND is_active = 1').run(id).changes),
    countActive: () => prep('SELECT COUNT(*) AS n FROM rooms WHERE is_active = 1').get().n,
  };
};
