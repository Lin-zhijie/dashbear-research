-- Run 跨端自动发现与工作区同步：
-- 1. 放宽单机唯一索引，允许不同机器同日创建同序号或同 bucket 的 Run 合并后无冲突共存；
-- 2. 记录 sync_origin 区分本机创建/接手与只读同步导入，防止自动归档/挂起误伤他端活跃 Run；
-- 3. 记录 disk_fingerprint 与 directory_missing 支持增量同步与分支切换缺失提示。
DROP INDEX IF EXISTS idx_runs_topic_date_sequence;
CREATE INDEX idx_runs_topic_date_sequence
  ON runs(topic_id, run_date, sequence_number);

DROP INDEX IF EXISTS idx_runs_open_daily_bucket;
CREATE INDEX idx_runs_open_daily_bucket
  ON runs(topic_id, bucket_key)
  WHERE run_type = 'daily' AND status <> 'archived' AND bucket_key IS NOT NULL;

ALTER TABLE runs ADD COLUMN sync_origin TEXT NOT NULL DEFAULT 'local'
  CHECK (sync_origin IN ('local', 'imported'));
ALTER TABLE runs ADD COLUMN disk_fingerprint TEXT;
ALTER TABLE runs ADD COLUMN directory_missing INTEGER NOT NULL DEFAULT 0
  CHECK (directory_missing IN (0, 1));
