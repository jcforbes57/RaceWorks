-- 039_stop_lap.sql — refuels the refuel count found are kept as stops too
-- (source 'refuel'; the bridge's own pit_stop items are 'bridge'), so both
-- are put on a lap by the same rule, the one holding the stop's time, and
-- one stop seen both ways ticks one lap. used_after_l is the fuel count
-- after the fill, for the row the stop lands on.

ALTER TABLE telemetry_pit_stops ADD COLUMN source VARCHAR(10) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'bridge' AFTER bridge_id;
ALTER TABLE telemetry_pit_stops ADD COLUMN used_after_l DECIMAL(6,2) NULL AFTER used_before_l;
