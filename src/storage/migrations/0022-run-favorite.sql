-- 收藏只是独立的查看标记：不改变状态、队列、挂起标记与任何计时，
-- 也不写入工作区文件（run.json / manifest / README）；被收藏的 Run 仍照常留在它原本的队列里。
ALTER TABLE runs ADD COLUMN favorite INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_runs_favorite
  ON runs(topic_id, favorite)
  WHERE favorite = 1;
