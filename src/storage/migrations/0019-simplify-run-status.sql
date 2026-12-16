-- 去除 Run 历史遗留的 completed / cancelled 中间状态：未归档 Run 统一为 active，仅归档 Run 为 archived。
UPDATE runs
SET status = 'active',
    completed_at = NULL,
    closed_at = NULL,
    close_reason = NULL
WHERE status IN ('completed', 'cancelled');

-- 同步收敛进展报告里的历史 completed / cancelled 状态：活跃 Run 归为 in_progress，已归档 Run 归为 reviewing。
UPDATE run_progress
SET status = CASE
  WHEN EXISTS (SELECT 1 FROM runs WHERE runs.id = run_progress.run_id AND runs.status = 'archived')
    THEN 'reviewing'
  ELSE 'in_progress'
END
WHERE status IN ('completed', 'cancelled');
