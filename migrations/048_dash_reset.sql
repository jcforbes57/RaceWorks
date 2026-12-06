-- 048_dash_reset.sql — when the driver reset the dash's fuel count after a
-- stop (the MRK press the bridge reports, on its pit_stop item or a
-- dash_reset item of its own) and the bridge's fuel used since the fill at
-- that moment. A Used dash typed from the dash counts from the reset, so the
-- run sheet adds this to it to get litres since the fill.

ALTER TABLE telemetry_pit_stops ADD COLUMN dash_reset_at DATETIME(3) NULL AFTER used_after_l;
ALTER TABLE telemetry_pit_stops ADD COLUMN used_at_dash_reset_l DECIMAL(6,3) NULL AFTER dash_reset_at;
