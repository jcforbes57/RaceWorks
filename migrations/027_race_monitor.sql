-- 027_race_monitor.sql — the field's live timing from Race Monitor.
--
-- The event holds its Race Monitor race (the number in a link like
-- race-monitor.com/Live/Race/162619). The run sheet connects to Race
-- Monitor's live feed from the browser, like Race Monitor's own page, for
-- the running order, gaps around our car and where a stop would put us.
ALTER TABLE events ADD COLUMN race_monitor_race VARCHAR(20) NULL AFTER race_control_tabs;
