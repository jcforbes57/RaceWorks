-- 001_core.sql — teams, accounts, people, tracks, cars, events and track sessions.
--
-- Conventions used by every RaceWorks table (docs/data-model.md has the why):
--   * id is a UUIDv7 in CHAR(36) ascii. Readable in phpMyAdmin, sorts by
--     creation time, and can be generated on a phone while offline.
--   * Team-owned tables carry team_id. The app's scope() helper refuses to
--     query them without filtering on it.
--   * DATETIME columns hold UTC. DATE columns are plain calendar dates.
--   * Distance is km, fuel litres, tread/thickness mm, durations milliseconds.
--     The UI converts to each team's preferred units.
--   * Statements end with a semicolon at the end of a line (the migrator splits
--     on that), so keep semicolons out of default values and comments.

CREATE TABLE IF NOT EXISTS teams (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	name VARCHAR(120) NOT NULL,
	short_name VARCHAR(20) NULL,
	timezone VARCHAR(64) NOT NULL DEFAULT 'America/New_York',
	distance_unit ENUM('mi','km') NOT NULL DEFAULT 'mi',
	tread_unit ENUM('mm','32nds','in') NOT NULL DEFAULT 'mm',
	fuel_unit ENUM('L','gal') NOT NULL DEFAULT 'L',
	base_name VARCHAR(120) NULL,
	base_address VARCHAR(255) NULL,
	logo_url VARCHAR(255) NULL,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Accounts are global, not per team: one login can belong to several teams
-- (team_members), with a different role on each.
-- email is VARCHAR(190) because utf8mb4 uses up to 4 bytes per character and
-- older MySQL versions cap an index at 767 bytes (190 x 4 = 760).
CREATE TABLE IF NOT EXISTS users (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	email VARCHAR(190) NOT NULL,
	name VARCHAR(120) NOT NULL,
	password_hash VARCHAR(255) NOT NULL,
	is_active TINYINT(1) NOT NULL DEFAULT 1,
	force_password_change TINYINT(1) NOT NULL DEFAULT 0,
	last_login_at DATETIME NULL,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	UNIQUE KEY uq_users_email (email)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- A person is a record (crew, driver, client). A user is a login. Many people
-- never log in, so the two are separate and team_members.person_id links them.
CREATE TABLE IF NOT EXISTS people (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	first_name VARCHAR(80) NOT NULL,
	last_name VARCHAR(80) NULL,
	nickname VARCHAR(60) NULL,
	email VARCHAR(190) NULL,
	phone VARCHAR(40) NULL,
	is_crew TINYINT(1) NOT NULL DEFAULT 1,
	is_driver TINYINT(1) NOT NULL DEFAULT 0,
	is_client TINYINT(1) NOT NULL DEFAULT 0,
	primary_role VARCHAR(80) NULL,
	secondary_role VARCHAR(80) NULL,
	shirt_size VARCHAR(10) NULL,
	fav_snacks VARCHAR(255) NULL,
	fav_drinks VARCHAR(255) NULL,
	coffee ENUM('yes','no') NULL,
	fav_driver_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	roommate_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	notes TEXT NULL,
	is_active TINYINT(1) NOT NULL DEFAULT 1,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	KEY ix_people_team_name (team_id, last_name, first_name),
	CONSTRAINT fk_people_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
	CONSTRAINT fk_people_fav_driver FOREIGN KEY (fav_driver_id) REFERENCES people (id) ON DELETE SET NULL,
	CONSTRAINT fk_people_roommate FOREIGN KEY (roommate_id) REFERENCES people (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Sensitive details live in their own table so a normal people query can't
-- pull them by accident. Viewing them needs the people.private permission,
-- and the travel ID number is encrypted (Core/Crypto.php).
CREATE TABLE IF NOT EXISTS person_private (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	person_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	allergies VARCHAR(255) NULL,
	dietary VARCHAR(255) NULL,
	emergency_contact VARCHAR(255) NULL,
	known_traveler_enc VARCHAR(255) NULL,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	UNIQUE KEY uq_person_private_person (person_id),
	CONSTRAINT fk_person_private_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
	CONSTRAINT fk_person_private_person FOREIGN KEY (person_id) REFERENCES people (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- One row per loyalty program, instead of one column per program as in the
-- spreadsheet. A new airline or hotel chain is a new row, not a schema change.
CREATE TABLE IF NOT EXISTS person_loyalty (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	person_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	program VARCHAR(60) NOT NULL,
	number_enc VARCHAR(255) NOT NULL,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	KEY ix_person_loyalty_person (person_id),
	CONSTRAINT fk_person_loyalty_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
	CONSTRAINT fk_person_loyalty_person FOREIGN KEY (person_id) REFERENCES people (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS team_members (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	user_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	role ENUM('owner','admin','manager','engineer','crew','viewer') NOT NULL DEFAULT 'viewer',
	person_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	UNIQUE KEY uq_team_members (team_id, user_id),
	KEY ix_team_members_user (user_id),
	CONSTRAINT fk_team_members_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
	CONSTRAINT fk_team_members_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
	CONSTRAINT fk_team_members_person FOREIGN KEY (person_id) REFERENCES people (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Sign-in sessions. Only a SHA-256 hash of the cookie token is stored.
CREATE TABLE IF NOT EXISTS user_sessions (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	user_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	token_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	ip_address VARCHAR(45) NULL,
	user_agent VARCHAR(255) NULL,
	created_at DATETIME NOT NULL,
	last_seen_at DATETIME NOT NULL,
	expires_at DATETIME NOT NULL,
	revoked_at DATETIME NULL,
	PRIMARY KEY (id),
	UNIQUE KEY uq_user_sessions_token (token_hash),
	KEY ix_user_sessions_user (user_id),
	CONSTRAINT fk_user_sessions_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS login_attempts (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	email VARCHAR(190) NOT NULL,
	ip_address VARCHAR(45) NOT NULL,
	succeeded TINYINT(1) NOT NULL DEFAULT 0,
	attempted_at DATETIME NOT NULL,
	PRIMARY KEY (id),
	KEY ix_login_attempts_email (email, attempted_at),
	KEY ix_login_attempts_ip (ip_address, attempted_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS tracks (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	name VARCHAR(120) NOT NULL,
	short_name VARCHAR(20) NULL,
	address VARCHAR(255) NULL,
	city VARCHAR(80) NULL,
	state VARCHAR(40) NULL,
	postal_code VARCHAR(20) NULL,
	country VARCHAR(2) NOT NULL DEFAULT 'US',
	timezone VARCHAR(64) NOT NULL DEFAULT 'America/New_York',
	website_url VARCHAR(255) NULL,
	logo_url VARCHAR(255) NULL,
	map_url VARCHAR(255) NULL,
	paddock_map_url VARCHAR(255) NULL,
	distance_from_base_km DECIMAL(10,3) NULL,
	drive_minutes_from_base INT NULL,
	notes TEXT NULL,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	KEY ix_tracks_team_name (team_id, name),
	CONSTRAINT fk_tracks_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Length belongs to a layout, not a track: COTA's full course and national
-- course are different distances, and session mileage is laps x layout length.
CREATE TABLE IF NOT EXISTS track_layouts (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	track_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	name VARCHAR(80) NOT NULL DEFAULT 'Full course',
	length_km DECIMAL(10,4) NOT NULL,
	turns SMALLINT NULL,
	direction ENUM('cw','ccw') NULL,
	is_default TINYINT(1) NOT NULL DEFAULT 0,
	map_url VARCHAR(255) NULL,
	notes TEXT NULL,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	KEY ix_track_layouts_track (track_id),
	CONSTRAINT fk_track_layouts_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
	CONSTRAINT fk_track_layouts_track FOREIGN KEY (track_id) REFERENCES tracks (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Cars, trucks and trailers are all assets, so mileage and parts tracking
-- work the same way for a race car and the tow rig.
CREATE TABLE IF NOT EXISTS assets (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	kind ENUM('car','truck','trailer','other') NOT NULL DEFAULT 'car',
	nickname VARCHAR(60) NOT NULL,
	year SMALLINT NULL,
	make VARCHAR(60) NULL,
	model VARCHAR(80) NULL,
	color VARCHAR(40) NULL,
	vin VARCHAR(40) NULL,
	default_number VARCHAR(10) NULL,
	fuel_type VARCHAR(40) NULL,
	owner_person_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	owner_text VARCHAR(120) NULL,
	preferred_mechanic_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	preferred_engineer_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	base_km DECIMAL(12,3) NOT NULL DEFAULT 0,
	photo_url VARCHAR(255) NULL,
	notes TEXT NULL,
	is_active TINYINT(1) NOT NULL DEFAULT 1,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	KEY ix_assets_team (team_id, kind, nickname),
	CONSTRAINT fk_assets_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
	CONSTRAINT fk_assets_owner FOREIGN KEY (owner_person_id) REFERENCES people (id) ON DELETE SET NULL,
	CONSTRAINT fk_assets_mechanic FOREIGN KEY (preferred_mechanic_id) REFERENCES people (id) ON DELETE SET NULL,
	CONSTRAINT fk_assets_engineer FOREIGN KEY (preferred_engineer_id) REFERENCES people (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS series (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	name VARCHAR(120) NOT NULL,
	short_name VARCHAR(20) NULL,
	website_url VARCHAR(255) NULL,
	rulebook_url VARCHAR(255) NULL,
	logo_url VARCHAR(255) NULL,
	notes TEXT NULL,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	CONSTRAINT fk_series_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS events (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	series_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	track_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	layout_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	name VARCHAR(160) NOT NULL,
	start_date DATE NOT NULL,
	end_date DATE NOT NULL,
	status ENUM('planned','confirmed','completed','cancelled') NOT NULL DEFAULT 'planned',
	highlights TEXT NULL,
	notes TEXT NULL,
	share_token CHAR(32) CHARACTER SET ascii COLLATE ascii_bin NULL,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	UNIQUE KEY uq_events_share (share_token),
	KEY ix_events_team_date (team_id, start_date),
	CONSTRAINT fk_events_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
	CONSTRAINT fk_events_series FOREIGN KEY (series_id) REFERENCES series (id) ON DELETE SET NULL,
	CONSTRAINT fk_events_track FOREIGN KEY (track_id) REFERENCES tracks (id) ON DELETE SET NULL,
	CONSTRAINT fk_events_layout FOREIGN KEY (layout_id) REFERENCES track_layouts (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- A car entered in an event. Class, number and garage change per event, so
-- they live here rather than on the car.
CREATE TABLE IF NOT EXISTS event_entries (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	event_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	asset_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	class_name VARCHAR(40) NULL,
	race_number VARCHAR(10) NULL,
	garage VARCHAR(40) NULL,
	notes TEXT NULL,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	UNIQUE KEY uq_event_entries (event_id, asset_id),
	CONSTRAINT fk_event_entries_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
	CONSTRAINT fk_event_entries_event FOREIGN KEY (event_id) REFERENCES events (id) ON DELETE CASCADE,
	CONSTRAINT fk_event_entries_asset FOREIGN KEY (asset_id) REFERENCES assets (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Who is going and what they do there. "Team Manager" is a person's usual
-- role; "Lollipop" is their pit duty at this event.
CREATE TABLE IF NOT EXISTS event_assignments (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	event_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	person_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	entry_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	position VARCHAR(80) NULL,
	pit_duty VARCHAR(80) NULL,
	is_driver TINYINT(1) NOT NULL DEFAULT 0,
	sort_order INT NOT NULL DEFAULT 0,
	notes VARCHAR(255) NULL,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	UNIQUE KEY uq_event_assignments (event_id, person_id),
	CONSTRAINT fk_event_assignments_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
	CONSTRAINT fk_event_assignments_event FOREIGN KEY (event_id) REFERENCES events (id) ON DELETE CASCADE,
	CONSTRAINT fk_event_assignments_person FOREIGN KEY (person_id) REFERENCES people (id) ON DELETE CASCADE,
	CONSTRAINT fk_event_assignments_entry FOREIGN KEY (entry_id) REFERENCES event_entries (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- What a car did on track. Distance is worked out when read:
-- distance_km_override if set, otherwise laps x the layout's length. Fix a
-- layout length once and every session, car and part total follows.
CREATE TABLE IF NOT EXISTS track_sessions (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	event_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	asset_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	layout_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	kind ENUM('test','practice','qualifying','race','warmup','other') NOT NULL DEFAULT 'practice',
	name VARCHAR(80) NULL,
	starts_at DATETIME NOT NULL,
	laps INT NOT NULL DEFAULT 0,
	distance_km_override DECIMAL(10,3) NULL,
	notes TEXT NULL,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	KEY ix_track_sessions_asset (asset_id, starts_at),
	KEY ix_track_sessions_event (event_id, starts_at),
	CONSTRAINT fk_track_sessions_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
	CONSTRAINT fk_track_sessions_event FOREIGN KEY (event_id) REFERENCES events (id) ON DELETE SET NULL,
	CONSTRAINT fk_track_sessions_asset FOREIGN KEY (asset_id) REFERENCES assets (id) ON DELETE CASCADE,
	CONSTRAINT fk_track_sessions_layout FOREIGN KEY (layout_id) REFERENCES track_layouts (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Every create/update/delete made through scope() lands here: the change
-- history behind each record's "History" list and Settings > Change log.
CREATE TABLE IF NOT EXISTS audit_log (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	user_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	entity_type VARCHAR(40) NOT NULL,
	entity_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	action ENUM('create','update','delete') NOT NULL,
	changes MEDIUMTEXT NULL,
	created_at DATETIME NOT NULL,
	PRIMARY KEY (id),
	KEY ix_audit_entity (team_id, entity_type, entity_id),
	KEY ix_audit_team_time (team_id, created_at),
	CONSTRAINT fk_audit_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
