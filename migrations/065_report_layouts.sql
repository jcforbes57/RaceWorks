-- 065_report_layouts.sql — session data reports: how a car's logger export becomes report sections.
--
-- A layout maps the export's columns to named channels, groups them into sections and says how each is drawn
-- (see Reports\Layout). Cars that log the same channels share a layout: assets.report_layout_id.
CREATE TABLE IF NOT EXISTS report_layouts (
	id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	team_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
	name VARCHAR(80) NOT NULL,
	lap_time_channel VARCHAR(80) NULL,
	channels_json MEDIUMTEXT NOT NULL,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (id),
	KEY ix_report_layouts_team (team_id, name),
	CONSTRAINT fk_report_layouts_team FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE assets
	ADD COLUMN report_layout_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL AFTER odometer_unit,
	ADD CONSTRAINT fk_assets_report_layout FOREIGN KEY (report_layout_id) REFERENCES report_layouts (id) ON DELETE SET NULL;
