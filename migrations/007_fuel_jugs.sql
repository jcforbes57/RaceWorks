-- 007_fuel_jugs.sql — fuel jugs: rig-or-jugs per event, a register of
-- serialized jugs with their dry weights, and before/after weights per stop.
--
-- Fuel used is measured by weight: (before − after) ÷ fuel density. Weights
-- are stored in kg and density in kg per litre (6.05 lb/gal = 0.72495 kg/L);
-- the team chooses whether they're shown in lb or kg (Settings → Team).

ALTER TABLE teams ADD COLUMN weight_unit ENUM('lb','kg') NOT NULL DEFAULT 'lb' AFTER fuel_unit;
ALTER TABLE teams ADD COLUMN fuel_density_kg_l DECIMAL(7,5) NOT NULL DEFAULT 0.72495 AFTER weight_unit;

-- How fuel goes in at this event, and the fuel's density if it differs from
-- the team default (NULL = use the team's).
ALTER TABLE events ADD COLUMN fueling ENUM('rig','jugs') NOT NULL DEFAULT 'rig' AFTER status;
ALTER TABLE events ADD COLUMN fuel_density_kg_l DECIMAL(7,5) NULL AFTER fueling;

-- How much fuel a prepared jug normally holds, for the "jugs to full" column.
-- NULL = use the average measured from the latest weighed stop.
ALTER TABLE strategy_plans ADD COLUMN jug_fill_l DECIMAL(6,2) NULL AFTER full_fill_seconds;

-- One row per physical jug. label is the number painted on it ("1"); serial
-- is the maker's serial if it has one. empty_kg is the dry weight.
CREATE TABLE IF NOT EXISTS fuel_jugs (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	label VARCHAR(20) NOT NULL,
	serial VARCHAR(60) NULL,
	capacity_l DECIMAL(6,2) NOT NULL,
	empty_kg DECIMAL(9,5) NULL,
	notes VARCHAR(255) NULL,
	is_active TINYINT(1) NOT NULL DEFAULT 1,
	sort_order INT NOT NULL DEFAULT 0,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	UNIQUE KEY uq_fuel_jugs_label (team_id, label),
	CONSTRAINT fk_fuel_jugs_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- A fuel stop in a strategy plan. Stop 1 is applied to the first pit lap in
-- the lap log, stop 2 to the second, and so on, so weights can be entered
-- before the car has even pitted.
CREATE TABLE IF NOT EXISTS fuel_stops (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	plan_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	stop_no INT NOT NULL,
	notes VARCHAR(255) NULL,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	UNIQUE KEY uq_fuel_stops (plan_id, stop_no),
	CONSTRAINT fk_fuel_stops_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
	CONSTRAINT fk_fuel_stops_plan FOREIGN KEY (plan_id) REFERENCES strategy_plans (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- One jug's weights at one stop. A jug weighed before but not after is left
-- out of the total (and flagged) instead of counting as emptied.
CREATE TABLE IF NOT EXISTS fuel_stop_jugs (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	stop_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	jug_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	before_kg DECIMAL(9,5) NULL,
	after_kg DECIMAL(9,5) NULL,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	UNIQUE KEY uq_fuel_stop_jugs (stop_id, jug_id),
	CONSTRAINT fk_fuel_stop_jugs_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
	CONSTRAINT fk_fuel_stop_jugs_stop FOREIGN KEY (stop_id) REFERENCES fuel_stops (id) ON DELETE CASCADE,
	CONSTRAINT fk_fuel_stop_jugs_jug FOREIGN KEY (jug_id) REFERENCES fuel_jugs (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
