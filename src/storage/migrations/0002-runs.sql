CREATE TABLE protection_policies (
  topic_id TEXT PRIMARY KEY REFERENCES topics(id),
  version INTEGER NOT NULL CHECK (version >= 1),
  digest TEXT NOT NULL,
  policy_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE runs (
  id TEXT PRIMARY KEY,
  topic_id TEXT NOT NULL REFERENCES topics(id),
  run_type TEXT NOT NULL CHECK (run_type IN ('explore', 'change', 'daily')),
  status TEXT NOT NULL CHECK (status IN ('active', 'completed', 'cancelled', 'archived')),
  title TEXT NOT NULL,
  goal TEXT NOT NULL,
  slug TEXT NOT NULL,
  categories_json TEXT NOT NULL,
  tags_json TEXT NOT NULL,
  directory_path TEXT NOT NULL,
  relative_directory TEXT NOT NULL,
  sequence_number INTEGER NOT NULL CHECK (sequence_number >= 1),
  run_date TEXT NOT NULL,
  bucket_key TEXT,
  version INTEGER NOT NULL CHECK (version >= 1),
  owner_kind TEXT NOT NULL CHECK (owner_kind IN ('external-agent', 'dsh-session', 'user-ui')),
  owner_id TEXT NOT NULL,
  policy_version INTEGER NOT NULL,
  policy_digest TEXT NOT NULL,
  base_commit TEXT,
  candidate_path TEXT,
  candidate_status TEXT NOT NULL CHECK (candidate_status IN ('none', 'direct', 'prepared')),
  archive_category TEXT CHECK (archive_category IN ('adopted', 'lessons', 'daily')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT,
  archived_at TEXT
);

CREATE UNIQUE INDEX idx_runs_topic_directory
  ON runs(topic_id, directory_path);

CREATE UNIQUE INDEX idx_runs_topic_date_sequence
  ON runs(topic_id, run_date, sequence_number);

CREATE UNIQUE INDEX idx_runs_active_daily_bucket
  ON runs(topic_id, bucket_key)
  WHERE run_type = 'daily' AND status = 'active' AND bucket_key IS NOT NULL;

CREATE INDEX idx_runs_topic_status_updated
  ON runs(topic_id, status, updated_at DESC, id DESC);

CREATE TABLE patches (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(id),
  title TEXT NOT NULL,
  slug TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('candidate', 'official-dirty')),
  base_commit TEXT NOT NULL,
  patch_path TEXT NOT NULL,
  manifest_path TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('created', 'validated', 'applied', 'reversed')),
  affected_paths_json TEXT NOT NULL,
  validation_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  applied_at TEXT,
  reversed_at TEXT
);

CREATE INDEX idx_patches_run_created
  ON patches(run_id, created_at, id);
