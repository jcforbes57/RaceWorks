-- 004_strategy.sql — fuel and stint strategy with a live lap log.
--
-- The plan holds the inputs (the white cells of the spreadsheet). The laps
-- table holds what happened, one row per lap. Every calculated column (fuel
-- remaining, laps to go, stops to go...) is worked out in the browser from
-- these two (public/js/strategy-engine.js), so a formula can't be typed over
-- and every viewer sees the same numbers.

CREATE TABLE IF NOT EXISTS strategy_plans (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	event_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	entry_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	session_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	name VARCHAR(80) NOT NULL,
	race_start_at DATETIME NULL,
	race_length_ms INT NOT NULL,
	track_length_km DECIMAL(10,4) NULL,
	tank_capacity_l DECIMAL(6,2) NOT NULL,
	reserve_l DECIMAL(6,2) NOT NULL DEFAULT 0,
	start_fuel_l DECIMAL(6,2) NULL,
	fuel_per_lap_l DECIMAL(6,3) NOT NULL,
	fuel_per_lap_caution_l DECIMAL(6,3) NULL,
	fuel_per_lap_pace_l DECIMAL(6,3) NULL,
	target_lap_ms INT NOT NULL,
	full_fill_seconds DECIMAL(6,2) NULL,
	required_stops INT NOT NULL DEFAULT 0,
	min_stop_ms INT NULL,
	pit_lane_ms INT NULL,
	min_drive_ms INT NULL,
	max_stint_ms INT NULL,
	stint_rule_text VARCHAR(80) NULL,
	notes TEXT NULL,
	editor_user_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	editor_seen_at DATETIME NULL,
	revision INT NOT NULL DEFAULT 0,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	KEY ix_strategy_event (event_id),
	CONSTRAINT fk_strategy_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
	CONSTRAINT fk_strategy_event FOREIGN KEY (event_id) REFERENCES events (id) ON DELETE CASCADE,
	CONSTRAINT fk_strategy_entry FOREIGN KEY (entry_id) REFERENCES event_entries (id) ON DELETE SET NULL,
	CONSTRAINT fk_strategy_session FOREIGN KEY (session_id) REFERENCES track_sessions (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- One row per lap (or pace lap). The id is made in the browser, so a lap
-- typed while offline can be re-sent safely: the same id updates the same row.
-- flag: P pace, G green, Y yellow, GY green then yellow, YG yellow then green.
-- Pit columns are filled on the lap the car stopped.
CREATE TABLE IF NOT EXISTS strategy_laps (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	plan_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	seq INT NOT NULL,
	flag ENUM('P','G','Y','GY','YG') NOT NULL DEFAULT 'G',
	driver_person_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	lap_ms INT NULL,
	is_pit TINYINT(1) NOT NULL DEFAULT 0,
	fuel_in_car_l DECIMAL(6,2) NULL,
	fuel_added_l DECIMAL(6,2) NULL,
	seconds_plugged DECIMAL(6,2) NULL,
	dash_fuel_used_l DECIMAL(6,2) NULL,
	notes VARCHAR(255) NULL,
	deleted_at DATETIME NULL,
	created_by CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	KEY ix_strategy_laps_plan (plan_id, seq),
	CONSTRAINT fk_strategy_laps_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
	CONSTRAINT fk_strategy_laps_plan FOREIGN KEY (plan_id) REFERENCES strategy_plans (id) ON DELETE CASCADE,
	CONSTRAINT fk_strategy_laps_driver FOREIGN KEY (driver_person_id) REFERENCES people (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
