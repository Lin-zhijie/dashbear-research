-- 长期未活动 Run 的挂起标记：只加标记，不新增状态。
-- 任何真实活动（进展、patch、Git 提交）都会通过 runs.touch 清除它，
-- 因此挂起永远不会变成新的门禁。
ALTER TABLE runs ADD COLUMN suspended_at TEXT;

CREATE INDEX IF NOT EXISTS idx_runs_suspendable
  ON runs(status, last_activity_at)
  WHERE status = 'active' AND suspended_at IS NULL;
