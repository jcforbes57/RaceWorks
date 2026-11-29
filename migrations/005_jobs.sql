-- 005_jobs.sql — job lists (pre-event prep, between-session work, post-race
-- teardown) and reusable templates for them.
--
-- A template is just a job list with is_template = 1. "Use template" copies
-- it and its jobs into a new list for an event or a car, so the template
-- itself never gets checked off.

CREATE TABLE IF NOT EXISTS job_lists (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	title VARCHAR(160) NOT NULL,
	event_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	asset_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	is_template TINYINT(1) NOT NULL DEFAULT 0,
	notes TEXT NULL,
	archived_at DATETIME NULL,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	KEY ix_job_lists_team (team_id, is_template, archived_at),
	CONSTRAINT fk_job_lists_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
	CONSTRAINT fk_job_lists_event FOREIGN KEY (event_id) REFERENCES events (id) ON DELETE SET NULL,
	CONSTRAINT fk_job_lists_asset FOREIGN KEY (asset_id) REFERENCES assets (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS jobs (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	list_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	title VARCHAR(200) NOT NULL,
	details TEXT NULL,
	assignee_person_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	status ENUM('todo','doing','done') NOT NULL DEFAULT 'todo',
	due_date DATE NULL,
	sort_order INT NOT NULL DEFAULT 0,
	done_at DATETIME NULL,
	done_by CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	KEY ix_jobs_list (list_id, sort_order),
	KEY ix_jobs_assignee (assignee_person_id, status),
	CONSTRAINT fk_jobs_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
	CONSTRAINT fk_jobs_list FOREIGN KEY (list_id) REFERENCES job_lists (id) ON DELETE CASCADE,
	CONSTRAINT fk_jobs_assignee FOREIGN KEY (assignee_person_id) REFERENCES people (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
