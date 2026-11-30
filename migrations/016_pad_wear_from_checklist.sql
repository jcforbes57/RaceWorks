-- 016_pad_wear_from_checklist.sql — checklist pad readings go into the garage.
--
-- Pads are one part per corner (the inner and outer pad of that caliper).
-- Until now a pad reading used center_mm only. A checklist "Record pad
-- thickness" item gives both pads, so the inner pad goes in inside_mm and the
-- outer pad in outside_mm; center_mm stays for a single thickness entered on
-- the garage wear form. The part's lowest value still drives its status.
--
-- checklist_item_id ties a reading to the checklist item that wrote it, so
-- re-saving the item updates its readings instead of adding duplicates.
ALTER TABLE wear_readings ADD COLUMN checklist_item_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL AFTER session_id;
ALTER TABLE wear_readings ADD KEY ix_wear_checklist_item (checklist_item_id, part_id);
ALTER TABLE wear_readings ADD CONSTRAINT fk_wear_checklist_item FOREIGN KEY (checklist_item_id) REFERENCES checklist_items (id) ON DELETE SET NULL;

-- Existing "Record pad thickness" items in templates and open lists get the link.
UPDATE checklists SET definition = REPLACE(definition,
	'Record pad thickness | input: mm | fields: FA 1, FA 2, FA 3, FA 4, RA 1, RA 2, RA 3, RA 4',
	'Record pad thickness | input: mm | fields: FA 1, FA 2, FA 3, FA 4, RA 1, RA 2, RA 3, RA 4 | link: pads | note: Across each axle left to right: LF outer, LF inner, RF inner, RF outer')
	WHERE definition LIKE '%Record pad thickness | input: mm | fields: FA 1, FA 2, FA 3, FA 4, RA 1, RA 2, RA 3, RA 4%'
	AND definition NOT LIKE '%link: pads%';
UPDATE checklist_items SET spec = JSON_SET(spec, '$.link', 'pads', '$.note', 'Across each axle left to right: LF outer, LF inner, RF inner, RF outer')
	WHERE label = 'Record pad thickness' AND JSON_EXTRACT(spec, '$.link') IS NULL;
