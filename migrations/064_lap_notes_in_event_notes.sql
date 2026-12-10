-- 064_lap_notes_in_event_notes.sql — a run sheet's lap notes are event notes too.
--
-- Notes typed on a lap (something broke, the driver reported a vibration) are what the debrief is for, but
-- they lived only on the lap: not on the Notes tab, not reviewable, not counted. Now each lap with a note
-- has an event note tied to it (lap_id), so it can be given a kind (issue, suggestion...) and marked
-- reviewed like any other note.
--
-- The lap stays the source of the text: the note follows it (RunSheetNotes::sync) and goes when the lap or
-- its note does. lap_label is how the sheet names the lap ("Lap 23", "P2" for a pace lap) and who drove it.
ALTER TABLE event_notes
	ADD COLUMN lap_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL AFTER plan_id,
	ADD COLUMN lap_label VARCHAR(120) NULL AFTER lap_id,
	ADD UNIQUE KEY uq_event_notes_lap (lap_id),
	ADD CONSTRAINT fk_event_notes_lap FOREIGN KEY (lap_id) REFERENCES strategy_laps (id) ON DELETE CASCADE;
