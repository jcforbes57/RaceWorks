-- 066_report_uploads.sql — a session's data report has its own uploads, apart from the run sheet.
--
-- The logger exports a data report draws from (one row per lap, one column per channel), stored per run sheet but
-- never read by the run sheet itself: uploading them doesn't change the lap table. A session can have several: a
-- race's data comes a stint at a time, and any session where the engine was off (stopped in pit lane) is in parts.
-- seq orders them through the session. columns_json.use lists the runs in the file the report uses (a file holding
-- several runs restarts its lap numbers); missing means all of them. A session with no uploads here falls back to
-- the run sheet's own Logger data import (strategy_logger), if it has one.
CREATE TABLE IF NOT EXISTS report_uploads (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	plan_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	seq INT NOT NULL DEFAULT 0,
	source_name VARCHAR(160) NULL,
	columns_json TEXT NOT NULL,
	rows_json MEDIUMTEXT NOT NULL,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	KEY ix_report_uploads_plan (team_id, plan_id, seq),
	CONSTRAINT fk_report_uploads_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
	CONSTRAINT fk_report_uploads_plan FOREIGN KEY (plan_id) REFERENCES strategy_plans (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
