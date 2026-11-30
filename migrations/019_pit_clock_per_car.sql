-- 019_pit_clock_per_car.sql — the pit clock counts down per car, not per kind of item.
--
-- One car: one countdown to its next item, whatever it is (grid closed,
-- session start, session end). Several cars on different schedules (two
-- classes running at different times): one countdown per car. So a schedule
-- item now says which car it's for (entry_id; empty = every car) and simply
-- whether it's on the clock, replacing 018's Sessions / Deadlines columns.
ALTER TABLE schedule_items ADD COLUMN entry_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL AFTER event_id;
ALTER TABLE schedule_items ADD CONSTRAINT fk_schedule_entry FOREIGN KEY (entry_id) REFERENCES event_entries (id) ON DELETE SET NULL;
ALTER TABLE schedule_items ADD COLUMN on_clock TINYINT(1) NOT NULL DEFAULT 1 AFTER is_highlight;
UPDATE schedule_items SET on_clock = IF(clock_side = 'hide', 0, 1);
ALTER TABLE schedule_items DROP COLUMN clock_side;

-- Items the weekend planner made are titled "#979 P1": tie them to that car.
UPDATE schedule_items si
JOIN event_entries en ON en.event_id = si.event_id AND en.race_number IS NOT NULL AND en.race_number <> ''
	AND si.title LIKE CONCAT('#', en.race_number, ' %')
SET si.entry_id = en.id
WHERE si.entry_id IS NULL;
