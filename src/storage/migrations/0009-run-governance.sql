-- Run 治理：稳定交付键、验收契约、处置、活动时间、软删除痕迹与可恢复归档/工作区释放记录。
ALTER TABLE runs ADD COLUMN delivery_key TEXT;
ALTER TABLE runs ADD COLUMN parent_run_id TEXT REFERENCES runs(id);
ALTER TABLE runs ADD COLUMN disposition TEXT NOT NULL DEFAULT 'undecided'
  CHECK (disposition IN ('undecided', 'adopted', 'lessons', 'daily'));
ALTER TABLE runs ADD COLUMN acceptance_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE runs ADD COLUMN non_goals_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE runs ADD COLUMN last_activity_at TEXT;
ALTER TABLE runs ADD COLUMN next_check_at TEXT;
ALTER TABLE runs ADD COLUMN assignee_id TEXT;
ALTER TABLE runs ADD COLUMN close_reason TEXT;
ALTER TABLE runs ADD COLUMN closed_at TEXT;
ALTER TABLE runs ADD COLUMN reopened_at TEXT;
ALTER TABLE runs ADD COLUMN legacy INTEGER NOT NULL DEFAULT 0 CHECK (legacy IN (0, 1));

UPDATE runs SET
  disposition = CASE
    WHEN status = 'archived' AND archive_category IS NOT NULL THEN archive_category
    ELSE 'undecided'
  END,
  legacy = 1,
  closed_at = completed_at,
  last_activity_at = MAX(
    updated_at,
    COALESCE((SELECT MAX(run_progress.updated_at) FROM run_progress WHERE run_progress.run_id = runs.id), updated_at),
    COALESCE((SELECT MAX(patches.updated_at) FROM patches WHERE patches.run_id = runs.id), updated_at),
    COALESCE((SELECT MAX(git_operations.updated_at) FROM git_operations WHERE git_operations.run_id = runs.id), updated_at)
  );

CREATE UNIQUE INDEX idx_runs_topic_delivery_key
  ON runs(topic_id, delivery_key)
  WHERE delivery_key IS NOT NULL;
CREATE INDEX idx_runs_parent
  ON runs(parent_run_id, created_at);
CREATE INDEX idx_runs_topic_activity
  ON runs(topic_id, last_activity_at DESC, id DESC);

DROP INDEX IF EXISTS idx_runs_active_daily_bucket;
CREATE UNIQUE INDEX idx_runs_open_daily_bucket
  ON runs(topic_id, bucket_key)
  WHERE run_type = 'daily' AND status <> 'archived' AND bucket_key IS NOT NULL;

CREATE TABLE run_tombstones (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  topic_id TEXT NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  status TEXT NOT NULL,
  directory_path TEXT NOT NULL,
  relative_directory TEXT NOT NULL,
  reason TEXT NOT NULL,
  deleted_by TEXT NOT NULL,
  deleted_by_kind TEXT NOT NULL,
  snapshot_json TEXT NOT NULL,
  deleted_at TEXT NOT NULL
);
CREATE INDEX run_tombstones_topic_deleted
  ON run_tombstones(topic_id, deleted_at DESC);

CREATE TABLE run_workspace_releases (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  topic_id TEXT NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
  base_commit TEXT NOT NULL,
  snapshot_tree TEXT NOT NULL,
  patch_path TEXT,
  manifest_path TEXT,
  sha256 TEXT,
  affected_paths_json TEXT NOT NULL,
  reason TEXT NOT NULL,
  released_by TEXT NOT NULL,
  released_by_kind TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX run_workspace_releases_run
  ON run_workspace_releases(run_id, created_at DESC);

CREATE TABLE run_archive_operations (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  topic_id TEXT NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
  state TEXT NOT NULL CHECK (state IN ('intent', 'moving', 'manifested', 'completed', 'failed')),
  category TEXT NOT NULL CHECK (category IN ('adopted', 'lessons', 'daily')),
  summary TEXT NOT NULL,
  source_directory TEXT NOT NULL,
  target_directory TEXT NOT NULL,
  manifest_sha256 TEXT,
  error_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX run_archive_operations_run
  ON run_archive_operations(run_id, created_at DESC);

CREATE TABLE run_integrity_status (
  run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('verified', 'drift', 'missing', 'error')),
  details_json TEXT NOT NULL,
  checked_at TEXT NOT NULL
);
