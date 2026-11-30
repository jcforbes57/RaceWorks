-- 017_run_sheet_summary.sql — what each run sheet ended up with, for the car's history.
--
-- The run sheet page works out best lap and measured fuel per lap (full-to-full
-- stops and dash readings, the same numbers as its Stats table) and sends them
-- with each lap save, so other pages can show them without redoing the sums.
-- fuel_laps is how many laps the fuel figure is measured over.
ALTER TABLE strategy_plans ADD COLUMN summary_best_ms INT NULL AFTER dash_end_l;
ALTER TABLE strategy_plans ADD COLUMN summary_fuel_per_lap_l DECIMAL(7,4) NULL AFTER summary_best_ms;
ALTER TABLE strategy_plans ADD COLUMN summary_fuel_laps INT NULL AFTER summary_fuel_per_lap_l;
