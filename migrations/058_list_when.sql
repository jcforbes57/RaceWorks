-- 058_list_when.sql — when a checklist or job list is used, so the dashboard
-- can put the right lists in front of people at the right time:
--   planning  before the event (packing, travel, entries, car build)
--   track     at the track, each day (race-day checklists, car prep)
--   post      after the race (post-race checks, unpacking, repairs)
-- NULL: not tied to a time; the list never appears on the dashboard on its own.
-- A list started or copied from a template takes the template's setting.

ALTER TABLE checklists ADD COLUMN used_when ENUM('planning', 'track', 'post') NULL AFTER is_template;
ALTER TABLE job_lists ADD COLUMN used_when ENUM('planning', 'track', 'post') NULL AFTER is_template;
