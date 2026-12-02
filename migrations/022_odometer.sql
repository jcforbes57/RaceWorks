-- 022_odometer.sql — the odometer is the truth for distance.
--
-- Sessions only count laps on track. A car also covers test drives, dyno
-- runs, the paddock and car shows, so its odometer is what parts' lives are
-- measured by. Readings are stored in km; each car says whether its
-- odometer reads km or miles, for typing and showing readings.
--
-- Between readings, the distance is shared out over the track sessions run
-- (src/Odometer.php); after the last reading sessions add an estimate until
-- the next one. A car with no readings works exactly as before.
ALTER TABLE assets ADD COLUMN odometer_unit ENUM('km','mi') NULL AFTER base_km;

CREATE TABLE IF NOT EXISTS odometer_readings (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	asset_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	read_at DATETIME NOT NULL,
	odometer_km DECIMAL(12,3) NOT NULL,
	-- Where it came from: typed on the car page, a run sheet's start / end,
	-- a session's start / end, or a checklist item.
	source ENUM('manual','run_sheet','session','checklist') NOT NULL DEFAULT 'manual',
	plan_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	session_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	checklist_item_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	which ENUM('start','end') NULL,
	note VARCHAR(255) NULL,
	created_by CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	KEY ix_odometer_asset (asset_id, read_at),
	KEY ix_odometer_plan (plan_id, which),
	KEY ix_odometer_session (session_id, which),
	KEY ix_odometer_item (checklist_item_id),
	CONSTRAINT fk_odometer_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
	CONSTRAINT fk_odometer_asset FOREIGN KEY (asset_id) REFERENCES assets (id) ON DELETE CASCADE,
	CONSTRAINT fk_odometer_plan FOREIGN KEY (plan_id) REFERENCES strategy_plans (id) ON DELETE CASCADE,
	CONSTRAINT fk_odometer_session FOREIGN KEY (session_id) REFERENCES track_sessions (id) ON DELETE CASCADE,
	CONSTRAINT fk_odometer_item FOREIGN KEY (checklist_item_id) REFERENCES checklist_items (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- The 718 work list's "KM on dash" becomes an odometer reading for the car.
UPDATE checklists SET definition = REPLACE(definition, 'KM on dash | input: km', 'Odometer on dash | link: odometer')
	WHERE definition LIKE '%KM on dash | input: km%';
UPDATE checklist_items SET label = 'Odometer on dash', spec = JSON_SET(spec, '$.link', 'odometer')
	WHERE label = 'KM on dash' AND JSON_EXTRACT(spec, '$.link') IS NULL;
