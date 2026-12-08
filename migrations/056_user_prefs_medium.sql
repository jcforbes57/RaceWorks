-- 056_user_prefs_medium.sql: the control screen keeps a person's named layouts in their preferences (up to 20 docks
-- beside the presets', src/UserPrefs.php SCREEN_MAX_BYTES), more than TEXT's 64 KB holds.

ALTER TABLE user_prefs MODIFY json MEDIUMTEXT NOT NULL;
