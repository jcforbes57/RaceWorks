-- 003_logistics.sql — everything in the event doc beyond the roster:
-- links, reusable text blocks, travel, lodging, the day-by-day schedule and meals.

CREATE TABLE IF NOT EXISTS event_links (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	event_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	label VARCHAR(120) NOT NULL,
	link_text VARCHAR(160) NULL,
	url VARCHAR(500) NOT NULL,
	sort_order INT NOT NULL DEFAULT 0,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	KEY ix_event_links_event (event_id, sort_order),
	CONSTRAINT fk_event_links_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
	CONSTRAINT fk_event_links_event FOREIGN KEY (event_id) REFERENCES events (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Reusable text for the event doc (Attire, Safety gear, Food notes...).
-- A block applies at one level: the whole team (series_id and event_id both
-- NULL), one series, or one event. The most specific block with a given
-- block_key wins, so an event can override the team's usual attire text.
CREATE TABLE IF NOT EXISTS text_blocks (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	series_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	event_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	block_key VARCHAR(40) NOT NULL,
	title VARCHAR(120) NOT NULL,
	body TEXT NOT NULL,
	sort_order INT NOT NULL DEFAULT 0,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	KEY ix_text_blocks_key (team_id, block_key),
	CONSTRAINT fk_text_blocks_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
	CONSTRAINT fk_text_blocks_series FOREIGN KEY (series_id) REFERENCES series (id) ON DELETE CASCADE,
	CONSTRAINT fk_text_blocks_event FOREIGN KEY (event_id) REFERENCES events (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- One leg of getting people or equipment there: the truck and trailer drive,
-- a flight, a rental car. is_tbd puts it on the event's open-items list.
CREATE TABLE IF NOT EXISTS travel_legs (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	event_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	mode ENUM('drive','tow','fly','rental','shuttle','other') NOT NULL DEFAULT 'drive',
	title VARCHAR(160) NOT NULL,
	asset_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	depart_at DATETIME NULL,
	arrive_at DATETIME NULL,
	from_place VARCHAR(160) NULL,
	to_place VARCHAR(160) NULL,
	carrier VARCHAR(80) NULL,
	reference VARCHAR(80) NULL,
	distance_km DECIMAL(10,1) NULL,
	people_text VARCHAR(255) NULL,
	notes TEXT NULL,
	is_tbd TINYINT(1) NOT NULL DEFAULT 0,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	KEY ix_travel_legs_event (event_id, depart_at),
	CONSTRAINT fk_travel_legs_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
	CONSTRAINT fk_travel_legs_event FOREIGN KEY (event_id) REFERENCES events (id) ON DELETE CASCADE,
	CONSTRAINT fk_travel_legs_asset FOREIGN KEY (asset_id) REFERENCES assets (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS lodgings (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	event_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	kind ENUM('hotel','rental','camping','other') NOT NULL DEFAULT 'hotel',
	name VARCHAR(160) NOT NULL,
	address VARCHAR(255) NULL,
	check_in_at DATETIME NULL,
	check_out_at DATETIME NULL,
	drive_minutes_to_track INT NULL,
	url VARCHAR(500) NULL,
	photo_url VARCHAR(500) NULL,
	confirmation VARCHAR(80) NULL,
	notes TEXT NULL,
	is_tbd TINYINT(1) NOT NULL DEFAULT 0,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	KEY ix_lodgings_event (event_id),
	CONSTRAINT fk_lodgings_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
	CONSTRAINT fk_lodgings_event FOREIGN KEY (event_id) REFERENCES events (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Who sleeps where. room is free text ("Bedroom 2", "Room 214").
CREATE TABLE IF NOT EXISTS lodging_guests (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	lodging_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	person_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	room VARCHAR(60) NULL,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	UNIQUE KEY uq_lodging_guests (lodging_id, person_id),
	CONSTRAINT fk_lodging_guests_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
	CONSTRAINT fk_lodging_guests_lodging FOREIGN KEY (lodging_id) REFERENCES lodgings (id) ON DELETE CASCADE,
	CONSTRAINT fk_lodging_guests_person FOREIGN KEY (person_id) REFERENCES people (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Day headings ("Thursday - Max Track Time, Load-in, Tech & Registration")
-- shared by the schedule and the food plan.
CREATE TABLE IF NOT EXISTS event_days (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	event_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	day_date DATE NOT NULL,
	title VARCHAR(160) NOT NULL,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	UNIQUE KEY uq_event_days (event_id, day_date),
	CONSTRAINT fk_event_days_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
	CONSTRAINT fk_event_days_event FOREIGN KEY (event_id) REFERENCES events (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS schedule_items (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	event_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	starts_at DATETIME NOT NULL,
	ends_at DATETIME NULL,
	title VARCHAR(200) NOT NULL,
	location VARCHAR(120) NULL,
	is_internal TINYINT(1) NOT NULL DEFAULT 1,
	is_highlight TINYINT(1) NOT NULL DEFAULT 0,
	notes VARCHAR(255) NULL,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	KEY ix_schedule_event (event_id, starts_at),
	CONSTRAINT fk_schedule_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
	CONSTRAINT fk_schedule_event FOREIGN KEY (event_id) REFERENCES events (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS meals (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	event_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	day_date DATE NOT NULL,
	slot ENUM('breakfast','lunch','dinner','snacks') NOT NULL,
	time_text VARCHAR(40) NULL,
	description VARCHAR(255) NULL,
	location VARCHAR(120) NULL,
	is_tbd TINYINT(1) NOT NULL DEFAULT 0,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	UNIQUE KEY uq_meals_slot (event_id, day_date, slot),
	CONSTRAINT fk_meals_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
	CONSTRAINT fk_meals_event FOREIGN KEY (event_id) REFERENCES events (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
