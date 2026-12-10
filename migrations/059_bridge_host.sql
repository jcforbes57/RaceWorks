-- 059_bridge_host.sql — where each Data Bridge install runs, for Settings → Telemetry.
-- remote_addr: the address its latest report came from, as RaceWorks sees it.
-- telemetry_key_id: the telemetry key the report was sent with.
-- (The install's own view of itself, hostname and LAN IPs, arrives in report_json as `host`.)

ALTER TABLE bridge_reports
	ADD COLUMN remote_addr VARCHAR(45) NULL AFTER report_json,
	ADD COLUMN telemetry_key_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL AFTER remote_addr;

-- teams.preferred_bridge_id: the install the team picked to do the work (cars, events, commands,
-- official timing). NULL is Automatic: every install works, as before. A picked install that has gone
-- silent is skipped until it reports again (Bridge::active).
ALTER TABLE teams ADD COLUMN preferred_bridge_id VARCHAR(64) NULL;
