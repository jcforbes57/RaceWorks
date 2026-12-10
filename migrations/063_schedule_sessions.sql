-- 063_schedule_sessions.sql — a run sheet belongs to a session on the schedule.
--
-- schedule_items.session_kind says a schedule item is time on track, and what kind:
--   practice, qualifying, race: a fixed session. The schedule is the truth for its start and length:
--     saving the item writes them into the run sheets linked to it, and a linked sheet's own form
--     shows them read-only. RaceWorks never moves a session on its own: a session started late on
--     purpose is still the scheduled session, and if the schedule really changes, edit the item.
--   open: open track time (an all-day test day). Its run sheets keep their own start times, as you go
--     out when you choose.
--   NULL: not on track (drivers' meeting, tech, a meal, "grid closed").
--
-- strategy_plans.schedule_item_id is the link, kept on the run sheet: one session on the schedule can
-- have a run sheet for each car (the same shape as strategy_plans.session_id → track_sessions).
-- Deleting the item leaves its run sheets, unlinked, with the times they had.
ALTER TABLE schedule_items
	ADD COLUMN session_kind ENUM('practice', 'qualifying', 'race', 'open') NULL AFTER title;

ALTER TABLE strategy_plans
	ADD COLUMN schedule_item_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL AFTER entry_id,
	ADD CONSTRAINT fk_plan_schedule_item FOREIGN KEY (schedule_item_id) REFERENCES schedule_items (id) ON DELETE SET NULL;

-- Best effort for what's already there: a run sheet and a schedule item at the same event, starting at the
-- same moment, for the same car or for every car, are the same session (the weekend planner made them
-- that way). A car's own item wins over an every-car one. Anything else stays unlinked and the Schedule
-- tab lists it as "not on the schedule", with a way to link it.
UPDATE strategy_plans sp
SET sp.schedule_item_id = (
	SELECT si.id FROM schedule_items si
	WHERE si.team_id = sp.team_id AND si.event_id = sp.event_id AND si.starts_at = sp.race_start_at
		AND (si.entry_id = sp.entry_id OR si.entry_id IS NULL)
		AND si.title NOT LIKE '%grid closed'
	ORDER BY si.entry_id IS NULL, si.created_at
	LIMIT 1
)
WHERE sp.schedule_item_id IS NULL AND sp.race_start_at IS NOT NULL;

-- The items those run sheets were matched to are on track, and of the run sheet's kind.
UPDATE schedule_items si
JOIN strategy_plans sp ON sp.schedule_item_id = si.id
SET si.session_kind = sp.mode
WHERE si.session_kind IS NULL;
