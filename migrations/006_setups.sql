-- 006_setups.sql — setup sheets.
--
-- A setup template lists the fields on a car's sheet, written as plain text
-- (see src/SetupSheet.php for the format), so changing the sheet never needs
-- a database change.
--
-- A setup is an immutable snapshot: "making a change" saves a NEW setup with
-- based_on_id pointing at the one it came from. History is never overwritten,
-- and the changes between any two setups are just a comparison of their
-- values, which is how the Changes view works.

CREATE TABLE IF NOT EXISTS setup_templates (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	name VARCHAR(120) NOT NULL,
	definition TEXT NOT NULL,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	CONSTRAINT fk_setup_templates_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS setups (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	asset_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	template_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	event_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	name VARCHAR(120) NOT NULL,
	values_json MEDIUMTEXT NOT NULL,
	notes TEXT NULL,
	based_on_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	created_by CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	KEY ix_setups_asset (asset_id, created_at),
	KEY ix_setups_event (event_id),
	CONSTRAINT fk_setups_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
	CONSTRAINT fk_setups_asset FOREIGN KEY (asset_id) REFERENCES assets (id) ON DELETE CASCADE,
	CONSTRAINT fk_setups_template FOREIGN KEY (template_id) REFERENCES setup_templates (id),
	CONSTRAINT fk_setups_event FOREIGN KEY (event_id) REFERENCES events (id) ON DELETE SET NULL,
	CONSTRAINT fk_setups_based_on FOREIGN KEY (based_on_id) REFERENCES setups (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Which setup a car ran in a session, so changes can be lined up with laps.
ALTER TABLE track_sessions ADD COLUMN setup_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL AFTER layout_id;
ALTER TABLE track_sessions ADD CONSTRAINT fk_track_sessions_setup FOREIGN KEY (setup_id) REFERENCES setups (id) ON DELETE SET NULL;
