-- 003: участники встреч (приглашённые сотрудники). Организатор — bookings.user_id.
CREATE TABLE IF NOT EXISTS booking_participants (
    booking_id INTEGER NOT NULL REFERENCES bookings (id) ON DELETE CASCADE,
    user_id    INTEGER NOT NULL REFERENCES users (id)    ON DELETE CASCADE,
    PRIMARY KEY (booking_id, user_id)
) WITHOUT ROWID;

-- «Куда меня пригласили»
CREATE INDEX IF NOT EXISTS idx_participants_user ON booking_participants (user_id, booking_id);
