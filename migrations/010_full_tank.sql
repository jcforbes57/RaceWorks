-- Pit stops: "Full tank" tick. When set, the car leaves the stop with the
-- plan's usable capacity and any litres added are kept for information
-- (and for measuring the stint's real L/lap), like the old sheet's
-- "Fuel in car" column typed as the full-tank value.
ALTER TABLE strategy_laps ADD COLUMN full_tank TINYINT(1) NOT NULL DEFAULT 0 AFTER is_pit;
