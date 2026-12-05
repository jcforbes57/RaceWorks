-- The public live page and overlay: a car's public link, and the data it shows.
--
-- assets.live_token: the car's public token (32 hex chars). While it is set, the
-- overlay page and the JSON at /api/live/{token}.json work without a sign-in;
-- clearing it turns every public page for the car off. Made on the car's page.
-- assets.live_slug: the friendly name in /live/{slug}, unique across all teams
-- (public links share one address space). It only works while a token is set.
-- assets.live_youtube_url: the car's current YouTube live stream, embedded on the
-- live page.
ALTER TABLE assets ADD COLUMN live_token CHAR(32) CHARACTER SET ascii COLLATE ascii_bin NULL AFTER podium_fuel_trusted_channel;
ALTER TABLE assets ADD COLUMN live_slug VARCHAR(40) CHARACTER SET ascii COLLATE ascii_bin NULL AFTER live_token;
ALTER TABLE assets ADD COLUMN live_youtube_url VARCHAR(255) NULL AFTER live_slug;
ALTER TABLE assets ADD UNIQUE KEY uq_assets_live_token (live_token);
ALTER TABLE assets ADD UNIQUE KEY uq_assets_live_slug (live_slug);

-- timing_standings: where our car runs, from Race Monitor through the bridge
-- (a standing item), the latest per car and timing session. at_ms is the
-- bridge's clock when it was worked out; an older one never replaces a newer.
CREATE TABLE IF NOT EXISTS timing_standings (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	asset_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	race VARCHAR(20) NOT NULL,
	session_key VARCHAR(80) NOT NULL,
	session_name VARCHAR(120) NULL,
	car_number VARCHAR(10) NOT NULL,
	class_name VARCHAR(80) NULL,
	position_overall INT NULL,
	cars_overall INT NULL,
	position_class INT NULL,
	cars_class INT NULL,
	laps INT NULL,
	ahead_car VARCHAR(10) NULL,
	ahead_ms INT NULL,
	behind_car VARCHAR(10) NULL,
	behind_ms INT NULL,
	time_left_s INT NULL,
	laps_to_go INT NULL,
	at_ms BIGINT NOT NULL,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	UNIQUE KEY uq_timing_standings (asset_id, session_key),
	KEY ix_timing_standings_latest (asset_id, at_ms),
	CONSTRAINT fk_timing_standings_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
	CONSTRAINT fk_timing_standings_asset FOREIGN KEY (asset_id) REFERENCES assets (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- track_outlines: a track's shape for the live map, as [lat, lon] points
-- simplified from one clean telemetry lap. Built the first time a live page
-- needs it, then kept. A row with no outline records a try that found no clean
-- lap yet, so the next try waits.
CREATE TABLE IF NOT EXISTS track_outlines (
	track_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	outline_json MEDIUMTEXT NULL,
	source_lap_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	built_at DATETIME NOT NULL,
	PRIMARY KEY (track_id),
	CONSTRAINT fk_track_outlines_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
	CONSTRAINT fk_track_outlines_track FOREIGN KEY (track_id) REFERENCES tracks (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
