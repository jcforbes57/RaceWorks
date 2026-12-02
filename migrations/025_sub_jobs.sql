-- 025_sub_jobs.sql — jobs can have sub-jobs (one level).
--
-- A job with sub-jobs is a heading for them: it ticks itself when they're
-- all done (and unticks when one isn't), and ticking it ticks them all.
-- Progress counts the work items: jobs without sub-jobs, and sub-jobs.
-- Deleting a job deletes its sub-jobs.
ALTER TABLE jobs ADD COLUMN parent_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL AFTER list_id;
ALTER TABLE jobs ADD KEY ix_jobs_parent (parent_id, sort_order);
ALTER TABLE jobs ADD CONSTRAINT fk_jobs_parent FOREIGN KEY (parent_id) REFERENCES jobs (id) ON DELETE CASCADE;
