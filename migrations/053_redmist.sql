-- Red Mist (redmist.racing) live timing: the run sheet's primary source, with
-- Race Monitor as the backup (public/js/timing-source.js, docs/redmist.md).
--
-- events.redmist_event: the event's Red Mist event id (the number in
-- redmist.racing/event/540). Null: the event has none.
--
-- timing_session_aliases: two timing sessions that are one session seen
-- through two sources. When a source takes over mid-race, its session key
-- differs from the one the laps so far were kept under; its first lap that
-- belongs to the kept session (the same car, and the same start of session:
-- when it crossed less its race time) records the new key as an alias of
-- the kept one, and every lap under the alias is kept under the kept key
-- (src/Timing.php), so no lap is counted twice and the sheet goes on filling.
ALTER TABLE events ADD COLUMN redmist_event INT UNSIGNED NULL AFTER race_monitor_race;

CREATE TABLE IF NOT EXISTS timing_session_aliases (
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	asset_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	alias_key VARCHAR(80) NOT NULL,
	session_key VARCHAR(80) NOT NULL,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (asset_id, alias_key),
	KEY ix_timing_session_aliases_team (team_id),
	CONSTRAINT fk_timing_session_aliases_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
	CONSTRAINT fk_timing_session_aliases_asset FOREIGN KEY (asset_id) REFERENCES assets (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
