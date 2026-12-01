-- 021_telemetry_flags.sql — race-control flags from a Flagtronics FT200 on
-- the car's CAN bus, sent by podium-tap as the start of each flag period.
--
-- scope: track (full-track state), car (a flag for this car), device (the
-- flag receiver itself: no signal, speeding warnings) or local (the flag
-- station the car is passing). A period lasts until the next one of the same
-- scope starts, so only starts are stored; a repeat of the state already
-- showing (a bridge restart) is folded into it when read.
-- level is how it is shown: green, yellow, purple, red, black, white,
-- checkered, blue, warn, info or none.
CREATE TABLE IF NOT EXISTS telemetry_flags (
	session_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	scope VARCHAR(10) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	started_at DATETIME(3) NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	state VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	label VARCHAR(80) NOT NULL,
	level VARCHAR(10) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	code INT NULL,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (session_id, scope, started_at),
	CONSTRAINT fk_telemetry_flags_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
	CONSTRAINT fk_telemetry_flags_session FOREIGN KEY (session_id) REFERENCES telemetry_sessions (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- The lap's flag (G, Y, GY, YG) came from the full-track flags telemetry
-- had for that lap. A save that changes it makes it the crew's again.
ALTER TABLE strategy_laps ADD COLUMN telemetry_flag TINYINT(1) NOT NULL DEFAULT 0 AFTER telemetry_fuel_done;
