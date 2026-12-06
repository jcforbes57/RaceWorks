-- Sectors and corners a person defines once per track.
--
-- track_sector_marks: a sector boundary, a point on the track line (lat/lon,
-- snapped to the outline when it was placed). The start/finish line is the
-- implicit first boundary, so N marks make N+1 sectors. Their order along the
-- lap is worked out from the outline (src/TrackSectors.php), not stored.
-- track_corners: a numbered corner, placed by hand. Only confirmed corners are
-- served to the bridge and the overlay.
CREATE TABLE IF NOT EXISTS track_sector_marks (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	track_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	name VARCHAR(60) NULL,
	lat DECIMAL(9,6) NOT NULL,
	lon DECIMAL(9,6) NOT NULL,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	KEY ix_track_sector_marks_track (track_id),
	CONSTRAINT fk_track_sector_marks_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
	CONSTRAINT fk_track_sector_marks_track FOREIGN KEY (track_id) REFERENCES tracks (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS track_corners (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	track_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	number INT NOT NULL,
	name VARCHAR(60) NULL,
	lat DECIMAL(9,6) NOT NULL,
	lon DECIMAL(9,6) NOT NULL,
	confirmed TINYINT(1) NOT NULL DEFAULT 0,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	UNIQUE KEY uq_track_corners_number (track_id, number),
	CONSTRAINT fk_track_corners_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
	CONSTRAINT fk_track_corners_track FOREIGN KEY (track_id) REFERENCES tracks (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Optional names for the sectors, by position in lap order (a JSON list: index 0 is the sector from the line to the
-- first boundary). Kept by position, so adding a line doesn't rename anything.
ALTER TABLE tracks ADD COLUMN sector_names TEXT NULL;
