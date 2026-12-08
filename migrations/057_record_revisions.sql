-- 057_record_revisions.sql — several people edit one run sheet at once.
--
-- edit_rev counts the human saves of a record (telemetry and timing fills don't
-- move it); edited_by / edited_at say whose save was last, and edited_fields
-- ({field: [user id, ms]}) who changed each field, for "Cody changed this 8 s
-- ago". A save sends the edit_rev and the values it started from, and
-- the server merges field by field (src/Concurrency.php).
--
-- strategy_plans.writer_*: the browser tab elected to post official timing
-- while no bridge is following the race (src/TimingWriter.php). summary_rev:
-- the sheet revision the stored summary was worked out from.
--
-- sheet_presence: who has each sheet open, and which window they are typing
-- in (src/SheetPresence.php). One row per browser tab.

ALTER TABLE strategy_laps
	ADD COLUMN edit_rev INT UNSIGNED NOT NULL DEFAULT 0,
	ADD COLUMN edited_by CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	ADD COLUMN edited_at DATETIME(3) NULL,
	ADD COLUMN edited_fields MEDIUMTEXT NULL;

ALTER TABLE strategy_runs
	ADD COLUMN edit_rev INT UNSIGNED NOT NULL DEFAULT 0,
	ADD COLUMN edited_by CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	ADD COLUMN edited_at DATETIME(3) NULL,
	ADD COLUMN edited_fields MEDIUMTEXT NULL;

ALTER TABLE lap_notes_planned
	ADD COLUMN edit_rev INT UNSIGNED NOT NULL DEFAULT 0,
	ADD COLUMN edited_by CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	ADD COLUMN edited_at DATETIME(3) NULL,
	ADD COLUMN edited_fields MEDIUMTEXT NULL;

ALTER TABLE event_assignments
	ADD COLUMN edit_rev INT UNSIGNED NOT NULL DEFAULT 0,
	ADD COLUMN edited_by CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	ADD COLUMN edited_at DATETIME(3) NULL,
	ADD COLUMN edited_fields MEDIUMTEXT NULL;

ALTER TABLE strategy_plans
	ADD COLUMN edit_rev INT UNSIGNED NOT NULL DEFAULT 0,
	ADD COLUMN edited_by CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	ADD COLUMN edited_at DATETIME(3) NULL,
	ADD COLUMN edited_fields MEDIUMTEXT NULL,
	ADD COLUMN writer_client_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	ADD COLUMN writer_user_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	ADD COLUMN writer_seen_at DATETIME(3) NULL,
	ADD COLUMN summary_rev INT UNSIGNED NULL;

CREATE TABLE IF NOT EXISTS sheet_presence (
	plan_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	client_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	user_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	window_id VARCHAR(40) CHARACTER SET ascii COLLATE ascii_bin NULL,
	record_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	seen_at DATETIME(3) NOT NULL,
	editing_at DATETIME(3) NULL,
	PRIMARY KEY (plan_id, client_id),
	KEY idx_sheet_presence_seen (plan_id, seen_at),
	CONSTRAINT fk_sheet_presence_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
	CONSTRAINT fk_sheet_presence_plan FOREIGN KEY (plan_id) REFERENCES strategy_plans (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
