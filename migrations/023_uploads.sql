-- 023_uploads.sql — logos, maps, photos and rule books uploaded here instead
-- of linked from other sites (where links break).
--
-- Files live in storage/uploads/{team}/ (outside the web root) and are
-- served at /f/{token}: the token is random and long, so a file can only be
-- found by someone given its link, and the shared team doc and the pit clock
-- (no account) can show logos. Fields keep holding a link: "/f/{token}" for
-- an upload, so older links pasted from other sites keep working.
CREATE TABLE IF NOT EXISTS uploads (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	token CHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	original_name VARCHAR(255) NOT NULL,
	mime VARCHAR(80) NOT NULL,
	ext VARCHAR(8) NOT NULL,
	size_bytes INT NOT NULL,
	width INT NULL,
	height INT NULL,
	sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	created_by CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	UNIQUE KEY uq_uploads_token (token),
	KEY ix_uploads_hash (team_id, sha256),
	CONSTRAINT fk_uploads_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
