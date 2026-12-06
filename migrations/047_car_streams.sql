-- A car's stream, run from RaceWorks (docs/stream.md): the mode people ask
-- for, and what the stream host (overlay-server on zeus) last said about
-- itself. One row per car; the row exists once someone sets the stream up on
-- the car's Stream page.
--
-- mode: hold, arm, auto, live or idle. arm_at_utc is only set for arm. seq goes
-- up on every change a person makes: the host applies a mode only when seq is
-- higher than the last one it applied (0 = nobody has asked for anything yet).
-- key_hash: sha256 of the host key (shown once when made); NULL = no key.
-- status_json: the host's latest status report as it sent it (at most 8 KiB),
-- received at status_at.
CREATE TABLE IF NOT EXISTS car_streams (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	asset_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	host_name VARCHAR(40) NOT NULL DEFAULT 'zeus',
	key_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
	mode VARCHAR(10) CHARACTER SET ascii NOT NULL DEFAULT 'hold',
	arm_at_utc DATETIME NULL,
	seq INT UNSIGNED NOT NULL DEFAULT 0,
	set_by CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	set_at DATETIME NULL,
	status_json TEXT NULL,
	status_at DATETIME NULL,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	UNIQUE KEY uq_car_streams_asset (asset_id),
	KEY idx_car_streams_team (team_id),
	CONSTRAINT fk_car_streams_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
	CONSTRAINT fk_car_streams_asset FOREIGN KEY (asset_id) REFERENCES assets (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
