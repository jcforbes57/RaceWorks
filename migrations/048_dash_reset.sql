-- 048_dash_reset.sql — the driver resetting the dash's fuel count (the MRK
-- press podium-tap reports, on a pit_stop item or a dash_reset item of its
-- own): when it began (at), the stop it belongs to (pit_start_at, the
-- pit_stop's start_at; null for a press with no stop) and the litres from
-- that stop's fill to the press (used_l; slightly negative for a press just
-- before the fill counted). One per car and time: a press sent again is the
-- same press, and the latest copy wins. A Used dash typed from the dash
-- counts from the stop's latest press, so the run sheet adds used_l to it to
-- get litres since the fill.

CREATE TABLE IF NOT EXISTS telemetry_dash_resets (
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	asset_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	at DATETIME(3) NOT NULL,
	pit_start_at DATETIME(3) NULL,
	used_l DECIMAL(6,3) NOT NULL,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (team_id, asset_id, at),
	KEY ix_telemetry_dash_resets_stop (team_id, asset_id, pit_start_at),
	CONSTRAINT fk_telemetry_dash_resets_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
	CONSTRAINT fk_telemetry_dash_resets_asset FOREIGN KEY (asset_id) REFERENCES assets (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- The run sheet looks up each row's stop (and through it the dash reset) by the row it went on.
ALTER TABLE telemetry_pit_stops ADD KEY ix_telemetry_pit_stops_row (team_id, strategy_lap_id);
