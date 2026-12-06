-- 044_user_prefs.sql — small per-login settings that follow the person across
-- devices (the run sheet's layout is the first: key "sheet-layout"). One row
-- per user and key; the value is a JSON document the app validates before it
-- stores it (src/UserPrefs.php).

CREATE TABLE IF NOT EXISTS user_prefs (
	user_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	pref_key VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	json TEXT NOT NULL,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (user_id, pref_key),
	CONSTRAINT fk_user_prefs_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
