-- What a list's bulk action changed, so its Undo puts back exactly that
-- (src/BulkUndo.php). rows_json: the action, {id: {before, after}} for each
-- row whose columns changed (including a ticked job's sub-jobs and heading),
-- and the families undone together. Kept 10 minutes; an Undo uses it once.
CREATE TABLE IF NOT EXISTS bulk_undo (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	resource VARCHAR(40) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	rows_json MEDIUMTEXT NOT NULL,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	KEY ix_bulk_undo_created (created_at),
	CONSTRAINT fk_bulk_undo_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
