-- Run sheet basics kept where they belong, and copied into each new run sheet:
--
-- assets.tank_capacity_l: the car's usable fuel capacity (litres).
-- events.target_lap_ms: the lap time we aim for at this event (it depends on
-- the track and the car, so it's set per event).
ALTER TABLE assets ADD COLUMN tank_capacity_l DECIMAL(6,2) NULL AFTER fuel_type;
ALTER TABLE events ADD COLUMN target_lap_ms INT NULL AFTER layout_id;

-- Start each from what the run sheets already say: a car's latest run sheet,
-- an event's latest run sheet.
UPDATE assets a SET tank_capacity_l = (
	SELECT sp.tank_capacity_l FROM strategy_plans sp JOIN event_entries en ON en.id = sp.entry_id
	WHERE en.asset_id = a.id AND sp.team_id = a.team_id ORDER BY sp.created_at DESC LIMIT 1
) WHERE a.tank_capacity_l IS NULL;
UPDATE events e SET target_lap_ms = (
	SELECT sp.target_lap_ms FROM strategy_plans sp
	WHERE sp.event_id = e.id AND sp.team_id = e.team_id ORDER BY sp.created_at DESC LIMIT 1
) WHERE e.target_lap_ms IS NULL;
