-- 009_strategy_colours.sql — colour bands for the strategy sheet.
-- Fuel left and laps to reserve are green above "warn", yellow down to
-- "danger", then shade toward red as they reach 0. NULL = the defaults
-- (fuel 20 / 10 L, laps 10 / 5).

ALTER TABLE strategy_plans ADD COLUMN fuel_warn_l DECIMAL(6,2) NULL AFTER max_stint_ms;
ALTER TABLE strategy_plans ADD COLUMN fuel_danger_l DECIMAL(6,2) NULL AFTER fuel_warn_l;
ALTER TABLE strategy_plans ADD COLUMN laps_warn DECIMAL(5,1) NULL AFTER fuel_danger_l;
ALTER TABLE strategy_plans ADD COLUMN laps_danger DECIMAL(5,1) NULL AFTER laps_warn;
