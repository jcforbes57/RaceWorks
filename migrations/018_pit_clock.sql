-- 018_pit_clock.sql — the pit clock: track time and countdowns for the pit box TV.
--
-- Countdowns come from the event schedule. Each item picks a column:
--   left   "Sessions": counts down to the start, then (with an end time) to the end
--   right  "Deadlines": grid closed, tugger transit, … (counts down to the start)
--   hide   not on the clock
-- Series schedule items start on the left; the team's own items (meals,
-- meetings) start hidden and can be switched on one by one.
ALTER TABLE schedule_items ADD COLUMN clock_side ENUM('left','right','hide') NOT NULL DEFAULT 'left' AFTER is_highlight;
UPDATE schedule_items SET clock_side = 'hide' WHERE is_internal = 1;

-- Unlisted link for screens without an account (a TV in the pit box), like
-- the team doc's share link but separate, so either can be turned off alone.
ALTER TABLE events ADD COLUMN clock_token CHAR(32) CHARACTER SET ascii COLLATE ascii_bin NULL AFTER share_token;
ALTER TABLE events ADD UNIQUE KEY uq_events_clock (clock_token);

-- Run sheets with a pre-grid close time get a "grid closed" deadline, as the
-- weekend planner now makes for new ones.
INSERT INTO schedule_items (id, team_id, event_id, starts_at, title, is_internal, clock_side, notes)
SELECT UUID(), sp.team_id, sp.event_id, sp.pregrid_at,
	CONCAT(COALESCE(CONCAT('#', en.race_number, ' '), ''), sp.name, ' grid closed'), 1, 'right', 'From the run sheet'
FROM strategy_plans sp
LEFT JOIN event_entries en ON en.id = sp.entry_id
WHERE sp.pregrid_at IS NOT NULL
	AND NOT EXISTS (SELECT 1 FROM schedule_items si WHERE si.event_id = sp.event_id AND si.starts_at = sp.pregrid_at AND si.clock_side = 'right');
