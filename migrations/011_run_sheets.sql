-- 011_run_sheets.sql — run sheet modes, tires and stop records.
--
-- Strategy plans are shown as "run sheets" and now have a mode:
--   practice   laps and fuel burn, stops record setup changes and tire readings
--   qualifying fuel left, session time left and best lap up front
--   race       everything so far (stints, stop windows, forecast)
ALTER TABLE strategy_plans ADD COLUMN mode ENUM('practice','qualifying','race') NOT NULL DEFAULT 'race' AFTER name;

-- Tires on the car at the start of the run sheet:
-- {"set_id": "...", "tires": {"FL": "<part id>", "FR": ..., ...}}
ALTER TABLE strategy_plans ADD COLUMN start_tires TEXT NULL AFTER stint_rule_text;

-- What happened at a stop, on the pit lap (JSON, so it travels with the lap
-- through the offline outbox):
--   tire_set_id, tires {position: part id}   tires fitted (from the next lap)
--   readings {position: {kpa, in_c, mid_c, out_c}}   pressures / temperatures
--   setup "free text, one change per line"
ALTER TABLE strategy_laps ADD COLUMN stop_data TEXT NULL AFTER dash_fuel_used_l;

-- Laps each tire ran on each run sheet, rebuilt from the laps on every save.
-- Garage mileage reads this for run sheets that track tires (see Garage::usage).
CREATE TABLE IF NOT EXISTS strategy_tire_laps (
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	plan_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	part_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	position VARCHAR(10) NOT NULL,
	laps INT NOT NULL DEFAULT 0,
	PRIMARY KEY (plan_id, part_id, position),
	KEY ix_tire_laps_part (part_id),
	CONSTRAINT fk_tire_laps_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
	CONSTRAINT fk_tire_laps_plan FOREIGN KEY (plan_id) REFERENCES strategy_plans (id) ON DELETE CASCADE,
	CONSTRAINT fk_tire_laps_part FOREIGN KEY (part_id) REFERENCES parts (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Units for tire pressures and temperatures (stored as kPa and °C).
ALTER TABLE teams ADD COLUMN pressure_unit ENUM('psi','kPa','bar') NOT NULL DEFAULT 'psi' AFTER weight_unit;
ALTER TABLE teams ADD COLUMN temp_unit ENUM('F','C') NOT NULL DEFAULT 'F' AFTER pressure_unit;
