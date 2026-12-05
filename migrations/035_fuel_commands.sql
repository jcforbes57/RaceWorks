-- "Refuelled now" and "Undo last refuel" from the run sheet, for the
-- podium-tap bridge to apply to the car's fuel counters.
--
-- A command is pending until a bridge status report acks its id: applied, or
-- failed with the bridge's reason (message). Pending commands are listed per
-- car in GET /api/bridge. created_by is the signed-in user who pressed the
-- button. target is, for an undo, the refuel count the bridge last reported
-- when it was pressed: the bridge undoes only that refuel.
CREATE TABLE IF NOT EXISTS fuel_commands (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	asset_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	kind VARCHAR(10) CHARACTER SET ascii NOT NULL,
	status VARCHAR(10) CHARACTER SET ascii NOT NULL DEFAULT 'pending',
	target INT NULL,
	message VARCHAR(255) NULL,
	created_by CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	applied_at DATETIME(3) NULL,
	created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	KEY idx_fuel_commands_car (team_id, asset_id, status, created_at),
	CONSTRAINT fk_fuel_commands_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
	CONSTRAINT fk_fuel_commands_asset FOREIGN KEY (asset_id) REFERENCES assets (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
