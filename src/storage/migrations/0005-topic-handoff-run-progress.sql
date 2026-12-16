CREATE TABLE topic_handoffs (
  id TEXT PRIMARY KEY,
  topic_id TEXT NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('pending', 'claimed')),
  summary TEXT NOT NULL,
  state_json TEXT NOT NULL,
  target_role TEXT,
  created_by TEXT NOT NULL,
  created_by_kind TEXT NOT NULL,
  claimed_by TEXT,
  claimed_by_kind TEXT,
  claimed_at TEXT,
  version INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX topic_handoffs_topic_idx
  ON topic_handoffs(topic_id, status, created_at DESC);

CREATE TABLE run_progress (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL UNIQUE REFERENCES runs(id) ON DELETE CASCADE,
  topic_id TEXT NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (
    status IN ('not_started', 'in_progress', 'blocked', 'reviewing', 'completed', 'cancelled')
  ),
  summary TEXT NOT NULL,
  completed_json TEXT NOT NULL,
  in_progress_json TEXT NOT NULL,
  next_steps_json TEXT NOT NULL,
  blockers_json TEXT NOT NULL,
  decisions_json TEXT NOT NULL,
  evidence_json TEXT NOT NULL,
  artifacts_json TEXT NOT NULL,
  version INTEGER NOT NULL,
  created_by TEXT NOT NULL,
  created_by_kind TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  updated_by_kind TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX run_progress_topic_idx
  ON run_progress(topic_id, updated_at DESC);

INSERT INTO run_progress(
  id, run_id, topic_id, status, summary, completed_json, in_progress_json,
  next_steps_json, blockers_json, decisions_json, evidence_json, artifacts_json,
  version, created_by, created_by_kind, updated_by, updated_by_kind,
  created_at, updated_at
)
SELECT
  'rprog_' || substr(id, 5),
  id,
  topic_id,
  CASE status
    WHEN 'completed' THEN 'completed'
    WHEN 'cancelled' THEN 'cancelled'
    WHEN 'archived' THEN 'completed'
    ELSE 'not_started'
  END,
  goal,
  '[]',
  '[]',
  '[]',
  '[]',
  '[]',
  '[]',
  '[]',
  1,
  owner_id,
  owner_kind,
  owner_id,
  owner_kind,
  created_at,
  updated_at
FROM runs;

-- Run 级接续由 run_progress 承担；旧 handoffs 表不再保留可写或可读入口。
DROP TABLE IF EXISTS handoffs;
