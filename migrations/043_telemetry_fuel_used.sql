-- 043_telemetry_fuel_used.sql — the bridge's fuel counter at the line (litres
-- used since the fill), kept on every telemetry lap whatever Used dash holds.
-- A typed Used dash pairs with it: the run sheet anchors later telemetry
-- readings to the typed one and scales the counter to match the car's dash
-- (public/js/fuel-anchor.js).

ALTER TABLE strategy_laps ADD COLUMN telemetry_fuel_used_l DECIMAL(6,2) NULL AFTER telemetry_fuel_after_l;
