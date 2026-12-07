-- A car's stream settings, sent to the stream host (docs/stream.md "Settings"):
-- its YouTube stream key and its pull feeds. The overlay's look and layout stay
-- on the car (assets.live_look, assets.live_layout).
--
-- car_streams.config_seq goes up on every change to these or to the car's
-- overlay; the host fetches GET /api/stream/{asset}/config when it differs
-- from the one it last applied (0 = nothing set yet).
-- youtube_key_enc: the key, encrypted (Core\Crypto); the host needs the key
-- itself, so it cannot be hashed. Never shown to anyone after it is typed.
ALTER TABLE car_streams
	ADD COLUMN config_seq INT UNSIGNED NOT NULL DEFAULT 0 AFTER set_at,
	ADD COLUMN youtube_key_enc TEXT NULL AFTER config_seq,
	ADD COLUMN youtube_key_set_by CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL AFTER youtube_key_enc,
	ADD COLUMN youtube_key_set_at DATETIME NULL AFTER youtube_key_set_by;

-- A pull feed: a named secret RTMP path on the host that an outside party
-- reads the program from (at most 2 readers at a time).
-- path_enc: the secret path, encrypted (editors copy the link again later);
-- NULL once revoked. A revoked feed stays as a record of who revoked it.
CREATE TABLE IF NOT EXISTS car_stream_feeds (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	stream_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	name VARCHAR(60) NOT NULL,
	for_whom VARCHAR(120) NULL,
	path_enc TEXT NULL,
	created_by CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	link_replaced_at DATETIME NULL,
	revoked_at DATETIME NULL,
	revoked_by CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	KEY idx_car_stream_feeds_stream (stream_id, revoked_at),
	KEY idx_car_stream_feeds_team (team_id),
	CONSTRAINT fk_car_stream_feeds_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE,
	CONSTRAINT fk_car_stream_feeds_stream FOREIGN KEY (stream_id) REFERENCES car_streams (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
