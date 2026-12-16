-- 将 run_progress.status 彻底收敛为二元（active 正常 / blocked 阻塞）：
-- 去除 not_started / in_progress / reviewing / completed / cancelled 历史阶段状态机，
-- 仅保留是否阻塞声明；历史非 blocked 行统一折算为 active，并清空其 awaiting_kind。
CREATE TABLE run_progress_v2 (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL UNIQUE REFERENCES runs(id) ON DELETE CASCADE,
  topic_id TEXT NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('active', 'blocked')),
  awaiting_kind TEXT,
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

INSERT INTO run_progress_v2(
  id, run_id, topic_id, status, awaiting_kind, summary, completed_json, in_progress_json,
  next_steps_json, blockers_json, decisions_json, evidence_json, artifacts_json,
  version, created_by, created_by_kind, updated_by, updated_by_kind,
  created_at, updated_at
)
SELECT
  id, run_id, topic_id,
  CASE WHEN status = 'blocked' THEN 'blocked' ELSE 'active' END,
  CASE WHEN status = 'blocked' THEN awaiting_kind ELSE NULL END,
  summary, completed_json, in_progress_json,
  next_steps_json, blockers_json, decisions_json, evidence_json, artifacts_json,
  version, created_by, created_by_kind, updated_by, updated_by_kind,
  created_at, updated_at
FROM run_progress;

DROP TABLE run_progress;
ALTER TABLE run_progress_v2 RENAME TO run_progress;

CREATE INDEX run_progress_topic_idx
  ON run_progress(topic_id, updated_at DESC);
