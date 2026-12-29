-- Local-only recovery ledger. Never sync the snapshots to the research workspace.
CREATE TABLE run_cleanup_events (
  id TEXT PRIMARY KEY,
  topic_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  title TEXT NOT NULL,
  action TEXT NOT NULL CHECK(action IN ('tmp','removed','restored','purged')),
  at TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  files_json TEXT NOT NULL DEFAULT '[]',
  snapshot_json TEXT,
  restored_at TEXT,
  recover_until TEXT
);
CREATE INDEX run_cleanup_by_topic ON run_cleanup_events(topic_id,run_id,action);
CREATE INDEX run_cleanup_expiry ON run_cleanup_events(recover_until) WHERE recover_until IS NOT NULL;

-- Only an explicit save of the new preferences enrolls pre-upgrade temporary data.
CREATE TABLE run_cleanup_legacy (run_id TEXT PRIMARY KEY);
INSERT INTO run_cleanup_legacy SELECT id FROM runs;

-- A repeated receipt for identical bytes must not bump activity.
CREATE TABLE run_file_receipts (
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  relative_path TEXT NOT NULL,
  content_sha256 TEXT NOT NULL,
  PRIMARY KEY(run_id, relative_path)
);
