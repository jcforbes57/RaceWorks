-- 050_plan_retired.sql — the crew's "Mark car retired" on a run sheet: the
-- race lap the car retired on and when it was marked (UTC). Both NULL while
-- the car is in the race. The sheet shows "Retired" in place of the clock,
-- the stop call and the forecast once retired_lap is set.
--
-- strategy_laps.notes widens to 1000 characters: each piece of text a person
-- types stays capped at 255 (the lap form, a note editor), and a lap's notes
-- hold several of them (a lap-form note, a planned note, a note typed as the
-- lap arrived, "refuel detected") without cutting any.

ALTER TABLE strategy_plans ADD COLUMN retired_lap INT NULL;
ALTER TABLE strategy_plans ADD COLUMN retired_at DATETIME NULL AFTER retired_lap;
ALTER TABLE strategy_laps MODIFY notes VARCHAR(1000) NULL;
