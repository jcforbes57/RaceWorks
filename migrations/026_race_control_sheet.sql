-- 026_race_control_sheet.sql — race-control messages from the series' public sheet.
--
-- WRL keeps race control in a Google Sheet ("anyone with the link can view"),
-- one tab per race day. The series holds the sheet's link; each event day
-- uses the tab whose name matches its weekday, year and track, unless the
-- event picks one (race_control_tabs: {"2026-12-05": "1923638711", …}).
ALTER TABLE series ADD COLUMN race_control_sheet VARCHAR(255) NULL AFTER rulebook_url;
ALTER TABLE events ADD COLUMN race_control_tabs TEXT NULL AFTER clock_token;

-- Short-lived copies of things read from other sites (the sheet every 20 s,
-- its tab list every 10 min), shared by every screen.
CREATE TABLE IF NOT EXISTS feed_cache (
	cache_key VARCHAR(80) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	fetched_at DATETIME NOT NULL,
	body MEDIUMTEXT NOT NULL,
	PRIMARY KEY (cache_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
