-- 删除进展的「阻塞标记」与「阻塞项」：status（active / blocked）与 blockers_json 不再存在。
-- 需要用户回答的问题直接在对话里问，不落在 Run 上；因此不存在 AI 打了标记却忘记取消的情况。
-- status 被表级 CHECK 约束引用，不能直接 DROP COLUMN，按 0020 的方式重建表。
CREATE TABLE run_progress_v3 (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL UNIQUE REFERENCES runs(id) ON DELETE CASCADE,
  topic_id TEXT NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
  summary TEXT NOT NULL,
  completed_json TEXT NOT NULL,
  in_progress_json TEXT NOT NULL,
  next_steps_json TEXT NOT NULL,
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

INSERT INTO run_progress_v3(
  id, run_id, topic_id, summary, completed_json, in_progress_json,
  next_steps_json, decisions_json, evidence_json, artifacts_json,
  version, created_by, created_by_kind, updated_by, updated_by_kind,
  created_at, updated_at
)
SELECT
  id, run_id, topic_id, summary, completed_json, in_progress_json,
  next_steps_json, decisions_json, evidence_json, artifacts_json,
  version, created_by, created_by_kind, updated_by, updated_by_kind,
  created_at, updated_at
FROM run_progress;

DROP TABLE run_progress;
ALTER TABLE run_progress_v3 RENAME TO run_progress;

CREATE INDEX run_progress_topic_idx
  ON run_progress(topic_id, updated_at DESC);
