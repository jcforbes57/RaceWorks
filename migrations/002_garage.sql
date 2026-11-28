-- 002_garage.sql — serialized consumables: tires, brake discs, brake pads.
--
-- The core idea: a part's mileage is never stored. It is worked out from
--   installations   (which car and corner, from when to when)
--   track_sessions  (what that car did while the part was on it)
-- so correcting a session's laps or an install date fixes every total at once.
-- Where a part IS (on a car, in a set, on the shelf) is derived the same way.

CREATE TABLE IF NOT EXISTS part_types (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	name VARCHAR(60) NOT NULL,
	category ENUM('tire','brake_disc','brake_pad','other') NOT NULL DEFAULT 'other',
	positions VARCHAR(120) NOT NULL DEFAULT 'FL,FR,RL,RR',
	life_km DECIMAL(10,1) NULL,
	min_wear_mm DECIMAL(6,2) NULL,
	sort_order INT NOT NULL DEFAULT 0,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	CONSTRAINT fk_part_types_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- One row per physical, serial-numbered item. retired_at marks the end of
-- its life. Nothing here says where it is: that comes from installations.
CREATE TABLE IF NOT EXISTS parts (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	part_type_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	serial VARCHAR(60) NOT NULL,
	brand VARCHAR(60) NULL,
	model VARCHAR(80) NULL,
	size VARCHAR(60) NULL,
	purchased_on DATE NULL,
	cost DECIMAL(10,2) NULL,
	vendor VARCHAR(80) NULL,
	initial_km DECIMAL(10,1) NOT NULL DEFAULT 0,
	life_km DECIMAL(10,1) NULL,
	notes TEXT NULL,
	retired_on DATE NULL,
	retired_reason VARCHAR(255) NULL,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	UNIQUE KEY uq_parts_serial (team_id, part_type_id, serial),
	CONSTRAINT fk_parts_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
	CONSTRAINT fk_parts_type FOREIGN KEY (part_type_id) REFERENCES part_types (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- A named group of parts that usually travel together (a set of four tires).
-- Membership has dates because tires move between sets.
CREATE TABLE IF NOT EXISTS part_sets (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	part_type_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	name VARCHAR(60) NOT NULL,
	notes TEXT NULL,
	retired_on DATE NULL,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	CONSTRAINT fk_part_sets_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
	CONSTRAINT fk_part_sets_type FOREIGN KEY (part_type_id) REFERENCES part_types (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS part_set_members (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	set_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	part_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	slot VARCHAR(10) NULL,
	joined_at DATETIME NOT NULL,
	left_at DATETIME NULL,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	KEY ix_set_members_set (set_id, left_at),
	KEY ix_set_members_part (part_id, left_at),
	CONSTRAINT fk_set_members_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
	CONSTRAINT fk_set_members_set FOREIGN KEY (set_id) REFERENCES part_sets (id) ON DELETE CASCADE,
	CONSTRAINT fk_set_members_part FOREIGN KEY (part_id) REFERENCES parts (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- A part on a car at a position, from installed_at until removed_at
-- (NULL = still on). Installing a whole set writes one row per part.
CREATE TABLE IF NOT EXISTS installations (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	part_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	asset_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	position VARCHAR(10) NOT NULL,
	installed_at DATETIME NOT NULL,
	removed_at DATETIME NULL,
	install_note VARCHAR(255) NULL,
	remove_note VARCHAR(255) NULL,
	created_by CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	KEY ix_installations_asset (asset_id, position, removed_at),
	KEY ix_installations_part (part_id, installed_at),
	CONSTRAINT fk_installations_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
	CONSTRAINT fk_installations_part FOREIGN KEY (part_id) REFERENCES parts (id) ON DELETE CASCADE,
	CONSTRAINT fk_installations_asset FOREIGN KEY (asset_id) REFERENCES assets (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Wear measurements. Tires use all three columns (inside, center, outside).
-- Discs and pads record one thickness in center_mm.
CREATE TABLE IF NOT EXISTS wear_readings (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	part_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	measured_at DATETIME NOT NULL,
	inside_mm DECIMAL(6,2) NULL,
	center_mm DECIMAL(6,2) NULL,
	outside_mm DECIMAL(6,2) NULL,
	session_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	notes VARCHAR(255) NULL,
	created_by CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	KEY ix_wear_part (part_id, measured_at),
	CONSTRAINT fk_wear_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
	CONSTRAINT fk_wear_part FOREIGN KEY (part_id) REFERENCES parts (id) ON DELETE CASCADE,
	CONSTRAINT fk_wear_session FOREIGN KEY (session_id) REFERENCES track_sessions (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
