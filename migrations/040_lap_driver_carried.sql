-- Whether a lap row's driver is a copy carried forward from the row before
-- (or filled down by a crew edit) rather than chosen for that row. A copy is
-- cleared when the row becomes a pit stop row (the crew names the incoming
-- driver) and is replaced when the crew sets the driver of an earlier row.
ALTER TABLE strategy_laps ADD COLUMN driver_carried TINYINT(1) NOT NULL DEFAULT 0;
