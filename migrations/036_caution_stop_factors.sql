-- 036_caution_stop_factors.sql — how a caution changes the time-to-stop estimate.
-- Used when the run sheet has no caution laps of its own to measure: the lap
-- time is the green lap times this factor, the fuel per lap the green rate
-- times the fuel factor. caution_laps is how many more laps a caution is
-- assumed to last. NULL = the defaults (1.4, 0.5 and 3).

ALTER TABLE strategy_plans ADD COLUMN caution_lap_factor DECIMAL(4,2) NULL AFTER laps_danger;
ALTER TABLE strategy_plans ADD COLUMN caution_fuel_factor DECIMAL(4,2) NULL AFTER caution_lap_factor;
ALTER TABLE strategy_plans ADD COLUMN caution_laps TINYINT UNSIGNED NULL AFTER caution_fuel_factor;
