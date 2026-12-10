-- 059_bridge_host.sql — where each Data Bridge install runs, for Settings → Telemetry.
-- remote_addr: the address its latest report came from, as RaceWorks sees it.
-- telemetry_key_id: the telemetry key the report was sent with.
-- (The install's own view of itself, hostname and LAN IPs, arrives in report_json as `host`.)

ALTER TABLE bridge_reports
	ADD COLUMN remote_addr VARCHAR(45) NULL AFTER report_json,
	ADD COLUMN telemetry_key_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL AFTER remote_addr;
