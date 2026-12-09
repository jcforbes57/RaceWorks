-- 055_run_sheet_avg_green.sql — each run sheet's average green lap, beside its
-- best (017). The next sheet for the car at the same track takes it as the pace
-- to assume after the start, before its own first green lap. The run sheet
-- page sends it with its summary; NULL until it has.
ALTER TABLE strategy_plans ADD COLUMN summary_avg_green_ms INT NULL AFTER summary_best_ms;
