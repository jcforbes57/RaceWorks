-- Event notes and the debrief.
--
-- event_notes: issues, suggestions and things learned, written during an
-- event to review afterwards. Optionally about one car or one run sheet
-- (session). "Reviewed" marks it dealt with at the debrief.
CREATE TABLE IF NOT EXISTS event_notes (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	event_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	kind VARCHAR(12) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'note',
	body TEXT NOT NULL,
	asset_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	plan_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	reviewed_at DATETIME NULL,
	reviewed_by CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	created_by CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	KEY ix_event_notes_event (team_id, event_id, created_at),
	CONSTRAINT fk_event_notes_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
	CONSTRAINT fk_event_notes_event FOREIGN KEY (event_id) REFERENCES events (id) ON DELETE CASCADE,
	CONSTRAINT fk_event_notes_asset FOREIGN KEY (asset_id) REFERENCES assets (id) ON DELETE SET NULL,
	CONSTRAINT fk_event_notes_plan FOREIGN KEY (plan_id) REFERENCES strategy_plans (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- The best lap in each class of a timing session (Race Monitor), as the
-- run sheet's browser last saw it: for the debrief's "class best".
CREATE TABLE IF NOT EXISTS timing_class_bests (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	session_key VARCHAR(80) NOT NULL,
	session_name VARCHAR(120) NULL,
	class_name VARCHAR(80) NOT NULL,
	best_ms INT NOT NULL,
	best_car VARCHAR(10) NOT NULL,
	best_name VARCHAR(120) NULL,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	UNIQUE KEY uq_timing_class_bests (team_id, session_key, class_name),
	CONSTRAINT fk_timing_class_bests_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- A session's class best typed in on the debrief, for sessions official
-- timing didn't cover (or to correct it).
ALTER TABLE strategy_plans ADD COLUMN class_best_ms INT NULL AFTER timing_session;
ALTER TABLE strategy_plans ADD COLUMN class_best_by VARCHAR(120) NULL AFTER class_best_ms;

-- The timing session a run sheet watched (set only while the sheet's own
-- session is on, so a sheet left open can't take the next one's), and our
-- car's class in it: where the debrief finds the class best.
ALTER TABLE strategy_plans ADD COLUMN timing_seen_session VARCHAR(80) NULL AFTER class_best_by;
ALTER TABLE strategy_plans ADD COLUMN timing_class VARCHAR(80) NULL AFTER timing_seen_session;
