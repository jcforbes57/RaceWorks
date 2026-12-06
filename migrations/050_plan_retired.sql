-- 050_plan_retired.sql — the crew's "Mark car retired" on a run sheet: the
-- race lap the car retired on and when it was marked (UTC). Both NULL while
-- the car is in the race. The sheet shows "Retired" in place of the clock,
-- the stop call and the forecast once retired_lap is set.

ALTER TABLE strategy_plans ADD COLUMN retired_lap INT NULL;
ALTER TABLE strategy_plans ADD COLUMN retired_at DATETIME NULL AFTER retired_lap;
