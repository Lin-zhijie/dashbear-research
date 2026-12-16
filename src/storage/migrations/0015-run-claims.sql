-- 多 Agent 在同一个 Run 的 worktree 内协作：claims 记录谁在做哪一块。
-- 只是可见性事实，不构成任何写入或归档的前置条件。
CREATE TABLE run_claims (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  topic_id TEXT NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
  caller_id TEXT NOT NULL,
  caller_kind TEXT NOT NULL,
  scope TEXT NOT NULL,
  claimed_at TEXT NOT NULL
);

CREATE INDEX run_claims_run_idx
  ON run_claims(run_id, caller_id);
