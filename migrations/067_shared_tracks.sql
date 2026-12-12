-- 067_shared_tracks.sql — a master list of tracks shared by every team.
--
-- A RaceWorks admin (users.is_site_admin) marks a track shared (tracks.is_shared). Every team then sees it, with its
-- layouts, live map outline, sectors and corners, which stay with the track's own team_id (the team it was made in).
-- Only a RaceWorks admin edits a shared track. A team that wants to change one makes its own copy
-- (tracks.copied_from names the original), which takes its events and sessions with it. A team's own track can also
-- give way to a shared one ("Use the shared track instead"): its events and sessions move over and it is deleted.
--
-- What differs by team stays with the team: distance and drive time from the team's shop, and its notes. On a
-- team's own track those are the tracks columns, as before. On a shared track they are in team_tracks, one row per
-- team, so no team sees another's (sharing a track moves its team's values there and clears the columns).
ALTER TABLE tracks ADD COLUMN is_shared TINYINT(1) NOT NULL DEFAULT 0 AFTER team_id;
ALTER TABLE tracks ADD COLUMN copied_from CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL AFTER is_shared;
ALTER TABLE tracks ADD KEY ix_tracks_shared (is_shared, name);
ALTER TABLE tracks ADD CONSTRAINT fk_tracks_copied_from FOREIGN KEY (copied_from) REFERENCES tracks (id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS team_tracks (
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	track_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	distance_from_base_km DECIMAL(10,3) NULL,
	drive_minutes_from_base INT NULL,
	notes TEXT NULL,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (team_id, track_id),
	KEY ix_team_tracks_track (track_id),
	CONSTRAINT fk_team_tracks_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
	CONSTRAINT fk_team_tracks_track FOREIGN KEY (track_id) REFERENCES tracks (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
