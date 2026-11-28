-- 008_driver_fuel.sql — per-driver fuel rates and fuel-save laps, matching
-- the driver table in the race engineering sheet ("Lance" 1.95, "LanceY" 1.6,
-- "LanceFS" 1.8 L/lap).
--
-- A driver's rates belong to the driver at this event (event_assignments),
-- so every strategy plan at the event (Race 1, Race 2) uses them. Blank rates
-- fall back to the plan's.

ALTER TABLE event_assignments ADD COLUMN fuel_green_l DECIMAL(6,3) NULL AFTER is_driver;
ALTER TABLE event_assignments ADD COLUMN fuel_caution_l DECIMAL(6,3) NULL AFTER fuel_green_l;
ALTER TABLE event_assignments ADD COLUMN fuel_save_l DECIMAL(6,3) NULL AFTER fuel_caution_l;

-- The plan's own fuel-save rate (blank = same as green).
ALTER TABLE strategy_plans ADD COLUMN fuel_per_lap_save_l DECIMAL(6,3) NULL AFTER fuel_per_lap_pace_l;

-- A lap run in fuel-save mode burns at the fuel-save rate.
ALTER TABLE strategy_laps ADD COLUMN fuel_save TINYINT(1) NOT NULL DEFAULT 0 AFTER is_pit;
