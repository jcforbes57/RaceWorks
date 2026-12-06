-- 042_lap_notes_planned.sql — a note typed on a lap that has no row yet (the
-- lap in progress or a forecast one). It is keyed by the plan and the lap's
-- seq, so it follows the number, not a row; PlannedNotes::insertLap appends it
-- to the row's notes, and deletes it, in the transaction that creates the row.

CREATE TABLE IF NOT EXISTS lap_notes_planned (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	plan_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	seq INT NOT NULL,
	note VARCHAR(255) NOT NULL,
	updated_by CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	UNIQUE KEY uq_lap_notes_planned_seq (plan_id, seq),
	CONSTRAINT fk_lap_notes_planned_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
	CONSTRAINT fk_lap_notes_planned_plan FOREIGN KEY (plan_id) REFERENCES strategy_plans (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
