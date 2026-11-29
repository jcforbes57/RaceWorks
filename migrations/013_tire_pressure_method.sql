-- 013_tire_pressure_method.sql — the baseline tire pressure method.
--
-- A baseline cold pressure is defined at reference conditions (a baseline
-- tire temperature and a base track temperature). Each session corrects it
-- for the conditions on the day, measures growth to hot (adding back any
-- air bled off at stops) and suggests a new baseline, which the next
-- session for the same car starts from. Details: docs/strategy-formulas.md.

ALTER TABLE strategy_plans ADD COLUMN tire_base_tire_c DECIMAL(5,2) NULL AFTER laps_danger;
ALTER TABLE strategy_plans ADD COLUMN tire_base_track_c DECIMAL(5,2) NULL AFTER tire_base_tire_c;
-- Legal minimums from the series (stored as kPa).
ALTER TABLE strategy_plans ADD COLUMN cold_min_front_kpa DECIMAL(6,2) NULL AFTER tire_base_track_c;
ALTER TABLE strategy_plans ADD COLUMN cold_min_rear_kpa DECIMAL(6,2) NULL AFTER cold_min_front_kpa;
ALTER TABLE strategy_plans ADD COLUMN hot_min_kpa DECIMAL(6,2) NULL AFTER cold_min_rear_kpa;
-- The latest pressure results, saved by the sheet whenever pressures are saved:
-- {tires, baseline, target, actual_start, hot, bleed, growth, suggested} per position.
-- The next run sheet's baseline and the tire set history read this.
ALTER TABLE strategy_plans ADD COLUMN tire_summary TEXT NULL AFTER start_tires;
