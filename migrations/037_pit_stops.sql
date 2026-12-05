-- Pit stops the podium-tap bridge saw (the car stopped in the pit box): when
-- it stopped (start_at) and drove off (end_at), whether a refuel counted,
-- and the fuel count from before the fill. One per car and start, so a batch
-- sent twice or a backfill stores it once. applied_at is set once the stop
-- has been put on the car's run sheet (or found already there); until then
-- the stop waits for the lap row that contains its drive-off.
CREATE TABLE IF NOT EXISTS telemetry_pit_stops (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	session_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	asset_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	bridge_id VARCHAR(64) NULL,
	start_at DATETIME(3) NOT NULL,
	end_at DATETIME(3) NOT NULL,
	refuel TINYINT(1) NOT NULL DEFAULT 0,
	refuel_count INT NULL,
	trusted TINYINT(1) NOT NULL DEFAULT 0,
	used_before_l DECIMAL(6,2) NULL,
	lat DECIMAL(9,6) NULL,
	lon DECIMAL(9,6) NULL,
	dist_from_line_m DECIMAL(8,1) NULL,
	applied_at DATETIME NULL,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	UNIQUE KEY uq_telemetry_pit_stops (team_id, asset_id, start_at),
	KEY ix_telemetry_pit_stops_open (asset_id, applied_at, end_at),
	CONSTRAINT fk_telemetry_pit_stops_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
	CONSTRAINT fk_telemetry_pit_stops_session FOREIGN KEY (session_id) REFERENCES telemetry_sessions (id) ON DELETE CASCADE,
	CONSTRAINT fk_telemetry_pit_stops_asset FOREIGN KEY (asset_id) REFERENCES assets (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
