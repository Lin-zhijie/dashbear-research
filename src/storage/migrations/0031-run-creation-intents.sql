-- 仅记录尚未完成的创建，旧 Run 无需回填。预留与成功回执互斥。
CREATE TABLE run_creation_intents (
  topic_id TEXT NOT NULL,
  request_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  run_id TEXT NOT NULL UNIQUE REFERENCES runs(id) ON DELETE CASCADE,
  PRIMARY KEY (topic_id, request_key)
);
