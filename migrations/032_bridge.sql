-- The podium-tap bridge's control panel: what it reports, the Podium sign-in
-- handed to it, and the official track flags it reads.
--
-- bridge_reports: the latest status report of each bridge install, per team
-- (podium-tap sends one every ~30 s; the full report is kept as JSON for the
-- Settings → Telemetry panel and the run sheet's feed lights).
CREATE TABLE IF NOT EXISTS bridge_reports (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	bridge_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	version VARCHAR(40) NULL,
	podium_state VARCHAR(20) NULL,
	cookie_saved_at DATETIME NULL,
	report_json MEDIUMTEXT NOT NULL,
	reported_at DATETIME NOT NULL,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	UNIQUE KEY uq_bridge_reports (team_id, bridge_id),
	CONSTRAINT fk_bridge_reports_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- bridge_cookies: the Podium sign-in (podium_refresh_token) pasted in
-- Settings, encrypted, waiting for a bridge to collect it. One per team; the
-- row goes when a status report names its id in cookie_taken.
CREATE TABLE IF NOT EXISTS bridge_cookies (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	value_enc TEXT NOT NULL,
	pasted_at DATETIME NOT NULL,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	UNIQUE KEY uq_bridge_cookies_team (team_id),
	CONSTRAINT fk_bridge_cookies_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- timing_flags: the session's official track flag each time it changed, from
-- Race Monitor through the bridge.
CREATE TABLE IF NOT EXISTS timing_flags (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	race VARCHAR(20) NOT NULL,
	session_key VARCHAR(80) NOT NULL,
	flag VARCHAR(20) NOT NULL,
	started_at DATETIME(3) NOT NULL,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	UNIQUE KEY uq_timing_flags (team_id, session_key, started_at, flag),
	CONSTRAINT fk_timing_flags_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
