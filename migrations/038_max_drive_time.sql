-- 038_max_drive_time.sql — the longest one driver may stay in the car
-- (series rule, e.g. WRL 3:00:00), and how long before it the driver time
-- turns amber. NULL max = no limit; NULL warning = 30 min.

ALTER TABLE strategy_plans ADD COLUMN max_drive_ms INT NULL AFTER max_stint_ms;
ALTER TABLE strategy_plans ADD COLUMN drive_warn_ms INT NULL AFTER max_drive_ms;
