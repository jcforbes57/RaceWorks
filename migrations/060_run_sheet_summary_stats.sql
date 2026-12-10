-- 060_run_sheet_summary_stats.sql — the run sheet's figures per driver, for the event debrief.
--
-- The run sheet works out each driver's laps, best lap, average green lap and
-- drive time (its Stats table) and sends them with its summary, so the debrief
-- shows the sheet's own figures without redoing the sums. JSON:
-- {laps, best_ms, best_lap, best_driver, avg_green_ms, drive_ms, drivers: [{id,
-- laps, best_ms, best_lap, avg_green_ms, drive_ms}]}. summary_rev says which
-- sheet revision they were worked out at.
ALTER TABLE strategy_plans ADD COLUMN summary_stats TEXT NULL AFTER summary_fuel_laps;

-- Every sheet sends its summary again, with the figures per driver, the next time it is opened.
UPDATE strategy_plans SET summary_rev = NULL;
