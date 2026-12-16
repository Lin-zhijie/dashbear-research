-- 交付键不再唯一：同一 deliveryKey 可以对应多个目标不同的 Run。
-- 0009 的唯一索引会让“同交付键、不同目标”走新建路径时报 UNIQUE constraint failed，
-- 属于内核自己制造的门禁，这里放开为普通查找索引。
DROP INDEX IF EXISTS idx_runs_topic_delivery_key;
CREATE INDEX idx_runs_topic_delivery_key
  ON runs(topic_id, delivery_key, created_at DESC)
  WHERE delivery_key IS NOT NULL;
