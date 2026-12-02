-- 024_weather.sql — forecasts for the run sheet header and the team doc.
--
-- Forecasts come from Open-Meteo (no key) by the track's position. A track
-- without coordinates is looked up once by its city (matching its time zone)
-- and the result saved; they can also be typed on the track.
ALTER TABLE tracks ADD COLUMN latitude DECIMAL(9,6) NULL AFTER country;
ALTER TABLE tracks ADD COLUMN longitude DECIMAL(9,6) NULL AFTER latitude;

-- One forecast per position, kept 30 minutes so every page and screen shares
-- a fetch. Not per team: a forecast is public data about a place.
CREATE TABLE IF NOT EXISTS weather_cache (
	position_key VARCHAR(24) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	fetched_at DATETIME NOT NULL,
	body MEDIUMTEXT NOT NULL,
	PRIMARY KEY (position_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
