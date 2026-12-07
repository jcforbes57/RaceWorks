-- The car's Sentinel (in-car video) settings, as the podium-tap bridge reads
-- them, and the Check now / Apply buttons (docs/stream.md "Sentinel").
--
-- sentinel_status: the latest `sentinel` entry a bridge status report carried
-- for the car, reduced to the fields shown (src/Sentinel.php::clean), with the
-- bridge that sent it (only that bridge is offered the car's commands) and when.
-- The bridge never sends secrets: endpoints arrive with their key as "•••".
CREATE TABLE IF NOT EXISTS sentinel_status (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	asset_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	bridge_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	status_json TEXT NOT NULL,
	received_at DATETIME NOT NULL,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	UNIQUE KEY uq_sentinel_status_asset (asset_id),
	KEY idx_sentinel_status_team (team_id),
	CONSTRAINT fk_sentinel_status_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
	CONSTRAINT fk_sentinel_status_asset FOREIGN KEY (asset_id) REFERENCES assets (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- A Check now (sentinel_check) or Apply (sentinel_apply) for the bridge, like
-- fuel_commands: pending until a status report acks its id, applied or failed
-- with the bridge's message. confirm_stream_risk: the person confirmed that
-- saving may stop the car's stream mid-session (apply only).
CREATE TABLE IF NOT EXISTS sentinel_commands (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	asset_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	kind VARCHAR(20) CHARACTER SET ascii NOT NULL,
	confirm_stream_risk TINYINT(1) NOT NULL DEFAULT 0,
	status VARCHAR(10) CHARACTER SET ascii NOT NULL DEFAULT 'pending',
	message VARCHAR(255) NULL,
	created_by CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	applied_at DATETIME(3) NULL,
	created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	KEY idx_sentinel_commands_car (team_id, asset_id, status, created_at),
	CONSTRAINT fk_sentinel_commands_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
	CONSTRAINT fk_sentinel_commands_asset FOREIGN KEY (asset_id) REFERENCES assets (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
