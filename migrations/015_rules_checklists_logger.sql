-- 015_rules_checklists_logger.sql — series rules, weekend planning,
-- checklists, logger data, setup kinds, crew roles per car.

-- ── Series rules (2024 rules table in the run sheet workbook) ───────────────
-- Camber limits are the most negative allowed (e.g. -4.5°); ride heights are
-- minimums. Pressures in kPa. Run sheets default their legal minimums from here.
ALTER TABLE series ADD COLUMN min_weight_kg DECIMAL(7,2) NULL AFTER notes;
ALTER TABLE series ADD COLUMN min_weight_driver_kg DECIMAL(7,2) NULL AFTER min_weight_kg;
ALTER TABLE series ADD COLUMN camber_front_min DECIMAL(5,2) NULL AFTER min_weight_driver_kg;
ALTER TABLE series ADD COLUMN camber_rear_min DECIMAL(5,2) NULL AFTER camber_front_min;
ALTER TABLE series ADD COLUMN rh_front_min_mm DECIMAL(6,1) NULL AFTER camber_rear_min;
ALTER TABLE series ADD COLUMN rh_rear_min_mm DECIMAL(6,1) NULL AFTER rh_front_min_mm;
ALTER TABLE series ADD COLUMN cold_min_front_kpa DECIMAL(6,2) NULL AFTER rh_rear_min_mm;
ALTER TABLE series ADD COLUMN cold_min_rear_kpa DECIMAL(6,2) NULL AFTER cold_min_front_kpa;
ALTER TABLE series ADD COLUMN hot_min_kpa DECIMAL(6,2) NULL AFTER cold_min_rear_kpa;
ALTER TABLE series ADD COLUMN tire_rules TEXT NULL AFTER hot_min_kpa;

-- ── Weekend planning: pre-grid close per session ────────────────────────────
ALTER TABLE strategy_plans ADD COLUMN pregrid_at DATETIME NULL AFTER race_start_at;
-- Logger channels shown as extra lap-table columns (JSON list of names).
ALTER TABLE strategy_plans ADD COLUMN data_columns TEXT NULL AFTER tire_summary;

-- ── Logger data: one import per run sheet (per-lap export from the logger) ──
-- columns: channel names; rows: [{lap: n or null, label, values: {channel: number}}]
CREATE TABLE IF NOT EXISTS strategy_logger (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	plan_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	source_name VARCHAR(160) NULL,
	columns_json TEXT NOT NULL,
	rows_json MEDIUMTEXT NOT NULL,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	UNIQUE KEY uq_logger_plan (plan_id),
	CONSTRAINT fk_logger_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
	CONSTRAINT fk_logger_plan FOREIGN KEY (plan_id) REFERENCES strategy_plans (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ── Setups: what a snapshot is, and how it was measured ─────────────────────
ALTER TABLE setups ADD COLUMN kind ENUM('setup','tech','setdown','baseline') NOT NULL DEFAULT 'setup' AFTER name;
ALTER TABLE setups ADD COLUMN conditions VARCHAR(255) NULL AFTER kind;
ALTER TABLE setup_templates ADD COLUMN conditions VARCHAR(255) NULL AFTER definition;

-- ── Crew roles per car at an event ──────────────────────────────────────────
ALTER TABLE event_entries ADD COLUMN engineer_person_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL AFTER garage;
ALTER TABLE event_entries ADD COLUMN data_engineer_person_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL AFTER engineer_person_id;
ALTER TABLE event_entries ADD COLUMN mechanic_person_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL AFTER data_engineer_person_id;

-- ── Checklists ──────────────────────────────────────────────────────────────
-- A template is a checklist with is_template = 1 whose items are written as
-- text in `definition` (see src/Checklist.php). Starting one copies the items
-- into checklist_items for an event / car / run sheet. Every check records who
-- (checked_by, a user) and when, and goes into the change log.
CREATE TABLE IF NOT EXISTS checklists (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	title VARCHAR(160) NOT NULL,
	is_template TINYINT(1) NOT NULL DEFAULT 0,
	definition TEXT NULL,
	template_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	event_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	entry_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	plan_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	archived_at DATETIME NULL,
	created_by CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	KEY ix_checklists_event (event_id),
	KEY ix_checklists_plan (plan_id),
	CONSTRAINT fk_checklists_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
	CONSTRAINT fk_checklists_event FOREIGN KEY (event_id) REFERENCES events (id) ON DELETE CASCADE,
	CONSTRAINT fk_checklists_entry FOREIGN KEY (entry_id) REFERENCES event_entries (id) ON DELETE SET NULL,
	CONSTRAINT fk_checklists_plan FOREIGN KEY (plan_id) REFERENCES strategy_plans (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS checklist_items (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	checklist_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	section VARCHAR(120) NULL,
	label VARCHAR(255) NOT NULL,
	spec TEXT NULL,
	sort_order INT NOT NULL DEFAULT 0,
	status ENUM('ok','not_ok','na') NULL,
	value_json TEXT NULL,
	comment VARCHAR(500) NULL,
	checked_by CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	checked_at DATETIME NULL,
	job_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	KEY ix_checklist_items (checklist_id, sort_order),
	CONSTRAINT fk_checklist_items_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
	CONSTRAINT fk_checklist_items_list FOREIGN KEY (checklist_id) REFERENCES checklists (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
