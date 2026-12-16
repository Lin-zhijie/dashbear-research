-- 验证证据：内核记录「哪个工作区内容状态」被「哪条命令」在「什么时候」验证过。
-- 归档时只有树哈希仍对应当前内容的证据才允许用于免验证。
CREATE TABLE run_verifications (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  topic_id TEXT NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
  workspace_path TEXT NOT NULL,
  tree_hash TEXT NOT NULL,
  command TEXT NOT NULL,
  note TEXT,
  created_by TEXT NOT NULL,
  created_by_kind TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX run_verifications_run_idx
  ON run_verifications(run_id, created_at DESC);
