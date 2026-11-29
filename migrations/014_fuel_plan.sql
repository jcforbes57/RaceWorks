-- 014_fuel_plan.sql — fuel for sessions without fuel stops (sprint races,
-- practice, qualifying), from the team's run sheet workbook (Fuel tab).
--
-- Before: max required = L/lap × (session ÷ lap time) + reserve + transit;
--         required for the laps intended = L/lap × intended + reserve + transit.
-- After:  pump used = installed (start_fuel_l) − pumped out; dash used =
--         dash level at the start − at the end; each ÷ laps run = L/lap.

ALTER TABLE strategy_plans ADD COLUMN transit_fuel_l DECIMAL(6,2) NULL AFTER start_fuel_l;
ALTER TABLE strategy_plans ADD COLUMN intended_laps INT NULL AFTER transit_fuel_l;
ALTER TABLE strategy_plans ADD COLUMN pumpout_l DECIMAL(6,2) NULL AFTER intended_laps;
ALTER TABLE strategy_plans ADD COLUMN dash_start_l DECIMAL(6,2) NULL AFTER pumpout_l;
ALTER TABLE strategy_plans ADD COLUMN dash_end_l DECIMAL(6,2) NULL AFTER dash_start_l;
