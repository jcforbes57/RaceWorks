-- 020_telemetry.sql — live car telemetry from Podium (podium.live), sent by
-- the podium-tap bridge on a pit laptop to POST /api/telemetry.
--
-- Raw channel values arrive as JSON objects keyed by the logger's channel
-- names, because the channel list is whatever the logger is configured with
-- and grows whenever a CAN channel is added.

-- Keys the bridge sends in X-Podium-Tap-Key. Only the SHA-256 of a key is
-- stored; the key itself is shown once when it is created.
CREATE TABLE IF NOT EXISTS telemetry_keys (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	name VARCHAR(80) NOT NULL,
	key_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	last_used_at DATETIME NULL,
	revoked_at DATETIME NULL,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	UNIQUE KEY uq_telemetry_keys_hash (key_hash),
	CONSTRAINT fk_telemetry_keys_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Which Podium device is in this car: its device id or its streaming key
-- (the code typed into the logger). podium_fuel_used_channel optionally
-- names a channel holding fuel used since the last fill (e.g. podium-tap's
-- calc_fuel_used_l), which fills the lap log's "Dash used".
-- podium_fuel_refuels_channel counts refuels (NULL = calc_fuel_refuels): a
-- lap where it went up had a refuel. podium_fuel_trusted_channel is 1 while
-- the fuel-used count can be trusted (NULL = calc_fuel_trusted).
ALTER TABLE assets ADD COLUMN podium_device VARCHAR(64) NULL AFTER photo_url;
ALTER TABLE assets ADD COLUMN podium_fuel_used_channel VARCHAR(40) NULL AFTER podium_device;
ALTER TABLE assets ADD COLUMN podium_fuel_used_unit ENUM('L','gal') NOT NULL DEFAULT 'L' AFTER podium_fuel_used_channel;
ALTER TABLE assets ADD COLUMN podium_fuel_refuels_channel VARCHAR(40) NULL AFTER podium_fuel_used_unit;
ALTER TABLE assets ADD COLUMN podium_fuel_trusted_channel VARCHAR(40) NULL AFTER podium_fuel_refuels_channel;
ALTER TABLE assets ADD UNIQUE KEY uq_assets_podium_device (team_id, podium_device);

-- One Podium "event device": one car's stream in one Podium event (Podium
-- starts a new ad-hoc event each day). asset_id is set when the device
-- matches a car's podium_device. fuel_bridge_id is the podium-tap install
-- whose fuel counts fill run sheets ('' for batches that don't say);
-- another one following the same car (a second laptop) is recorded in
-- other_bridge_at and ignored for fuel.
CREATE TABLE IF NOT EXISTS telemetry_sessions (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	asset_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	podium_event_device_id VARCHAR(64) NOT NULL,
	podium_device_id VARCHAR(64) NULL,
	podium_streaming_key VARCHAR(64) NULL,
	device_name VARCHAR(120) NULL,
	event_name VARCHAR(160) NULL,
	channels_json MEDIUMTEXT NULL,
	fuel_bridge_id VARCHAR(64) NULL,
	other_bridge_at DATETIME(3) NULL,
	started_at DATETIME NULL,
	last_seen_at DATETIME(3) NULL,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	UNIQUE KEY uq_telemetry_sessions_ed (team_id, podium_event_device_id),
	KEY ix_telemetry_sessions_asset (asset_id, last_seen_at),
	CONSTRAINT fk_telemetry_sessions_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
	CONSTRAINT fk_telemetry_sessions_asset FOREIGN KEY (asset_id) REFERENCES assets (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- One completed lap as the bridge saw it. A lap is identified by when it
-- ended: the logger's lap counter restarts when the logger does, so lap
-- numbers repeat within a session. partial = the bridge joined mid-lap.
-- asset_id (the car at the time) finds the car's previous lap across
-- sessions; bridge_id is the podium-tap install that sent it first.
-- fuel_json: {channel: {at_line, used}}; stats_json: {channel: {min, max,
-- avg, first, last, n}} for every numeric channel during the lap.
CREATE TABLE IF NOT EXISTS telemetry_laps (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	session_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	asset_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	bridge_id VARCHAR(64) NULL,
	lap_no INT NOT NULL,
	lap_ms INT NULL,
	lap_time_source VARCHAR(10) NULL,
	start_at DATETIME(3) NULL,
	end_at DATETIME(3) NOT NULL,
	partial TINYINT(1) NOT NULL DEFAULT 0,
	laps_skipped INT NOT NULL DEFAULT 0,
	fuel_json MEDIUMTEXT NULL,
	stats_json MEDIUMTEXT NULL,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	UNIQUE KEY uq_telemetry_laps_end (session_id, end_at),
	KEY ix_telemetry_laps_asset (asset_id, end_at),
	CONSTRAINT fk_telemetry_laps_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
	CONSTRAINT fk_telemetry_laps_session FOREIGN KEY (session_id) REFERENCES telemetry_sessions (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Every channel about once a second (the server thins anything faster).
CREATE TABLE IF NOT EXISTS telemetry_samples (
	session_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	at DATETIME(3) NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	data_json MEDIUMTEXT NOT NULL,
	PRIMARY KEY (session_id, at),
	CONSTRAINT fk_telemetry_samples_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
	CONSTRAINT fk_telemetry_samples_session FOREIGN KEY (session_id) REFERENCES telemetry_sessions (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Filling the lap log from telemetry is switched on per run sheet by whoever
-- is in control. Laps ending before telemetry_from_at are ignored, and the
-- first telemetry lap goes to the first row after telemetry_seq_base (the
-- last row in the log when it was switched on).
ALTER TABLE strategy_plans ADD COLUMN telemetry_fill TINYINT(1) NOT NULL DEFAULT 0 AFTER notes;
ALTER TABLE strategy_plans ADD COLUMN telemetry_from_at DATETIME(3) NULL AFTER telemetry_fill;
ALTER TABLE strategy_plans ADD COLUMN telemetry_seq_base INT NOT NULL DEFAULT 0 AFTER telemetry_from_at;

-- The telemetry lap a row was filled from; each telemetry lap fills one row.
-- telemetry_placeholder marks a blank row telemetry added for a lap it
-- missed, for the person typing laps to fill in. A row telemetry added and
-- nobody has saved yet has created_by NULL; the editor's first save of it
-- sets created_by ("claims" it).
ALTER TABLE strategy_laps ADD COLUMN telemetry_lap_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL AFTER entered_ms;
ALTER TABLE strategy_laps ADD COLUMN telemetry_placeholder TINYINT(1) NOT NULL DEFAULT 0 AFTER telemetry_lap_id;
-- A stop telemetry ticked for a refuel: telemetry_pit. The crew's own tick
-- or untick on it is final (telemetry_pit_crew). The fuel-used readings
-- before and after the fill are kept so the stop can move to the crew's
-- in-lap (pit box past the timing line) without losing them.
ALTER TABLE strategy_laps ADD COLUMN telemetry_pit TINYINT(1) NOT NULL DEFAULT 0 AFTER telemetry_placeholder;
ALTER TABLE strategy_laps ADD COLUMN telemetry_pit_crew TINYINT(1) NOT NULL DEFAULT 0 AFTER telemetry_pit;
ALTER TABLE strategy_laps ADD COLUMN telemetry_fuel_before_l DECIMAL(6,2) NULL AFTER telemetry_pit_crew;
ALTER TABLE strategy_laps ADD COLUMN telemetry_fuel_after_l DECIMAL(6,2) NULL AFTER telemetry_fuel_before_l;
-- Fuel from the car's fuel laptop has been applied to the row. A lap that
-- first arrived from another laptop fills the lap time only; when the fuel
-- laptop's copy follows, its fuel is applied then.
ALTER TABLE strategy_laps ADD COLUMN telemetry_fuel_done TINYINT(1) NOT NULL DEFAULT 0 AFTER telemetry_fuel_after_l;
ALTER TABLE strategy_laps ADD UNIQUE KEY uq_strategy_laps_telemetry (telemetry_lap_id);
ALTER TABLE strategy_laps ADD CONSTRAINT fk_strategy_laps_telemetry FOREIGN KEY (telemetry_lap_id) REFERENCES telemetry_laps (id) ON DELETE SET NULL;
