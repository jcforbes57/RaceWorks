-- 021_wheels.sql — wheels as their own kind of part, with tires mounted on them.
--
-- A wheel is a serial-numbered part like a tire (it has a life: cracks,
-- inspections, curb damage), and wheels go in sets like tires. A tire is
-- mounted on a wheel at the tire shop and comes off again later, so the
-- pairing is kept as a history with dates, like installations.
--
-- While a tire is mounted on a wheel the two go on and off the car together:
-- installing or removing one does the same to the other, at the same corner.
ALTER TABLE part_types MODIFY category ENUM('tire','wheel','brake_disc','brake_pad','other') NOT NULL DEFAULT 'other';

CREATE TABLE IF NOT EXISTS tire_mounts (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	tire_part_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	wheel_part_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	mounted_at DATETIME NOT NULL,
	dismounted_at DATETIME NULL,
	note VARCHAR(255) NULL,
	created_by CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	KEY ix_mounts_tire (tire_part_id, dismounted_at),
	KEY ix_mounts_wheel (wheel_part_id, dismounted_at),
	CONSTRAINT fk_mounts_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
	CONSTRAINT fk_mounts_tire FOREIGN KEY (tire_part_id) REFERENCES parts (id) ON DELETE CASCADE,
	CONSTRAINT fk_mounts_wheel FOREIGN KEY (wheel_part_id) REFERENCES parts (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Every team gets a Wheel part type to start from (sorted next to tires).
INSERT INTO part_types (id, team_id, name, category, positions, sort_order)
SELECT UUID(), t.id, 'Wheel', 'wheel', 'FL,FR,RL,RR',
	COALESCE((SELECT MIN(pt.sort_order) FROM part_types pt WHERE pt.team_id = t.id AND pt.category = 'tire'), 10) + 1
FROM teams t
WHERE NOT EXISTS (SELECT 1 FROM part_types pt WHERE pt.team_id = t.id AND pt.category = 'wheel');

-- ── Brake pads and discs come in axle sets ──────────────────────────────────
-- A pad or disc set is for the front axle (FL, FR) or the rear (RL, RR),
-- never both. axle is NULL for sets of every corner (tires, wheels).
ALTER TABLE part_sets ADD COLUMN axle ENUM('front','rear') NULL AFTER part_type_id;
-- Existing brake sets take the axle of their current members; a set holding
-- both front and rear parts stays NULL and is flagged on the Sets page.
UPDATE part_sets ps JOIN part_types pt ON pt.id = ps.part_type_id
SET ps.axle = CASE
	WHEN NOT EXISTS (SELECT 1 FROM part_set_members m WHERE m.set_id = ps.id AND m.left_at IS NULL AND m.slot NOT LIKE 'F%') THEN 'front'
	WHEN NOT EXISTS (SELECT 1 FROM part_set_members m WHERE m.set_id = ps.id AND m.left_at IS NULL AND m.slot NOT LIKE 'R%') THEN 'rear'
	ELSE NULL END
WHERE pt.category IN ('brake_disc', 'brake_pad')
	AND EXISTS (SELECT 1 FROM part_set_members m WHERE m.set_id = ps.id AND m.left_at IS NULL);
