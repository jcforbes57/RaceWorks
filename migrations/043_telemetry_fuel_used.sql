-- 043_telemetry_fuel_used.sql — the bridge's fuel counter at the line (litres
-- used since the fill), kept on every telemetry lap whatever Used dash holds.
-- A typed Used dash pairs with it: the run sheet anchors later telemetry
-- readings to the typed one and scales the counter to match the car's dash
-- (public/js/fuel-anchor.js).
-- dash_fuel_source says who wrote Used dash: telemetry (the ingest, its pit
-- stop and undo paths) or typed (a user save that set or changed it); NULL
-- with no value, and on rows written before this column (the sheet guesses).

ALTER TABLE strategy_laps ADD COLUMN telemetry_fuel_used_l DECIMAL(6,2) NULL AFTER telemetry_fuel_after_l;
ALTER TABLE strategy_laps ADD COLUMN dash_fuel_source ENUM('telemetry', 'typed') NULL AFTER dash_fuel_used_l;
