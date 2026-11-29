-- 012_runs_and_lap_clock.sql — practice runs, lap include flag, lap clock.

-- "Include" tick: 0 leaves a lap out of best / average lap times and stats
-- (traffic, an off, a cut). Fuel and elapsed time still count it.
ALTER TABLE strategy_laps ADD COLUMN excluded TINYINT(1) NOT NULL DEFAULT 0 AFTER fuel_save;

-- When the lap was typed in (browser clock, ms since 1970 UTC). The lap clock
-- bar uses it to know roughly when the car last crossed the line.
ALTER TABLE strategy_laps ADD COLUMN entered_ms BIGINT NULL AFTER notes;

-- A run is the laps between two pit stops (practice mode). Runs are not
-- entered: they come from the stops. This holds what's recorded about each
-- one, keyed by the pit lap that started it (NULL = the first run).
--   start: {cold: {pos: kpa}, target: {pos: kpa}, weather: {air_c, track_c, humidity, sky}, setup}
--   end:   {hot: {pos: {kpa, in_c, mid_c, out_c}}, brakes: {pos: {disc_c, caliper_c}}, driver, engineer}
CREATE TABLE IF NOT EXISTS strategy_runs (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	plan_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	after_lap_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	data MEDIUMTEXT NOT NULL,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	UNIQUE KEY uq_runs_start (plan_id, after_lap_id),
	CONSTRAINT fk_runs_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
	CONSTRAINT fk_runs_plan FOREIGN KEY (plan_id) REFERENCES strategy_plans (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
