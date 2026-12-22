-- 仅记录本机首次观察到的产出前正文摘要。无人工状态，不改写工作区或跨端同步。
CREATE TABLE run_report_observations (
  run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
  body_digest TEXT NOT NULL
);
