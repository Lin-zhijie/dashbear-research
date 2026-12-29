-- Keep IDs, historical locations, references, favorites and old operation receipts intact.
-- Old metadata updates (including moves) did not necessarily represent research work.
UPDATE runs SET last_activity_at = MAX(created_at,
  COALESCE((SELECT MAX(updated_at) FROM run_progress WHERE run_id = runs.id), created_at),
  COALESCE((SELECT MAX(updated_at) FROM patches WHERE run_id = runs.id), created_at));
DROP INDEX IF EXISTS idx_runs_open_daily_bucket;
DROP INDEX IF EXISTS idx_runs_topic_status_updated;
DROP INDEX IF EXISTS idx_runs_suspendable;
CREATE INDEX idx_runs_daily_bucket ON runs(topic_id, bucket_key, created_at DESC, id DESC)
  WHERE run_type = 'daily' AND bucket_key IS NOT NULL;
CREATE INDEX idx_runs_topic_created ON runs(topic_id, created_at DESC, id DESC);
ALTER TABLE runs DROP COLUMN status;
ALTER TABLE runs DROP COLUMN archive_category;
ALTER TABLE runs DROP COLUMN completed_at;
ALTER TABLE runs DROP COLUMN archived_at;
ALTER TABLE runs DROP COLUMN disposition;
ALTER TABLE runs DROP COLUMN next_check_at;
ALTER TABLE runs DROP COLUMN close_reason;
ALTER TABLE runs DROP COLUMN closed_at;
ALTER TABLE runs DROP COLUMN reopened_at;
ALTER TABLE runs DROP COLUMN suspended_at;
ALTER TABLE runs DROP COLUMN keep_open;
