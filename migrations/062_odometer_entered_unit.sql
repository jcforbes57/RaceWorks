-- 062_odometer_entered_unit.sql — each odometer reading keeps the number and unit it was typed in.
--
-- A car's dash can change units (km to miles) partway through its life, so the car's odometer_unit is
-- only "what the dash reads now": the default for new readings and the unit readings are shown in.
-- odometer_km is still what every distance is worked out from; entered_value / entered_unit are what
-- was typed, so a reading typed in the wrong unit can be seen and put right (Odometer::misfits).
-- Readings from before this migration have NULL here: their typed unit wasn't recorded.

ALTER TABLE odometer_readings
	ADD COLUMN entered_value DECIMAL(12,3) NULL AFTER odometer_km,
	ADD COLUMN entered_unit ENUM('km', 'mi') NULL AFTER entered_value;
