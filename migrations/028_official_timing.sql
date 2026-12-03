-- Official timing (Race Monitor) as the first source of lap times.
--
-- timing_laps: each lap the timing system gave one of our cars, as the run
-- sheet's browser saw it. Kept per car (not per sheet), so two sheets open on
-- the same car record a lap once. Each is matched to the telemetry lap that
-- ended at the same moment, and the pair kept (lap time difference, clock
-- offset), so the two can be correlated later.
CREATE TABLE IF NOT EXISTS timing_laps (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	asset_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	source VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'race_monitor',
	session_key VARCHAR(80) NOT NULL,
	session_name VARCHAR(120) NULL,
	car_number VARCHAR(10) NOT NULL,
	lap_no INT NOT NULL,
	lap_ms INT NOT NULL,
	total_ms BIGINT NULL,
	crossed_at DATETIME(3) NOT NULL,
	telemetry_lap_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	telemetry_lap_ms INT NULL,
	lap_delta_ms INT NULL,
	clock_offset_ms INT NULL,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	UNIQUE KEY uq_timing_laps_lap (asset_id, session_key, lap_no),
	KEY ix_timing_laps_crossed (asset_id, crossed_at),
	KEY ix_timing_laps_telemetry (telemetry_lap_id),
	CONSTRAINT fk_timing_laps_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
	CONSTRAINT fk_timing_laps_asset FOREIGN KEY (asset_id) REFERENCES assets (id) ON DELETE CASCADE,
	CONSTRAINT fk_timing_laps_telemetry FOREIGN KEY (telemetry_lap_id) REFERENCES telemetry_laps (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Filling a run sheet from official timing, like telemetry fill: from the
-- moment it's switched on, and from one timing session only (the first one
-- that fills it), so a sheet left open can't take the next session's laps.
ALTER TABLE strategy_plans ADD COLUMN timing_fill TINYINT(1) NOT NULL DEFAULT 0 AFTER telemetry_seq_base;
ALTER TABLE strategy_plans ADD COLUMN timing_from_at DATETIME(3) NULL AFTER timing_fill;
ALTER TABLE strategy_plans ADD COLUMN timing_seq_base INT NOT NULL DEFAULT 0 AFTER timing_from_at;
ALTER TABLE strategy_plans ADD COLUMN timing_session VARCHAR(80) NULL AFTER timing_seq_base;

-- Where a row's lap time came from: official, telemetry or manual (typed).
ALTER TABLE strategy_laps ADD COLUMN timing_lap_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL AFTER telemetry_lap_id;
ALTER TABLE strategy_laps ADD COLUMN lap_source VARCHAR(10) CHARACTER SET ascii COLLATE ascii_bin NULL AFTER lap_ms;
ALTER TABLE strategy_laps ADD UNIQUE KEY uq_strategy_laps_timing (timing_lap_id);
ALTER TABLE strategy_laps ADD CONSTRAINT fk_strategy_laps_timing FOREIGN KEY (timing_lap_id) REFERENCES timing_laps (id) ON DELETE SET NULL;
UPDATE strategy_laps SET lap_source = IF(telemetry_lap_id IS NOT NULL, 'telemetry', 'manual') WHERE lap_ms IS NOT NULL;
