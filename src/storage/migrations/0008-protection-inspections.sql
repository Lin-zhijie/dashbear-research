-- 发现结果是可失效的核对快照；实际权限仍以保护策略和 ACL 核验为准。
CREATE TABLE protection_inspections (
  topic_id TEXT PRIMARY KEY REFERENCES topics(id) ON DELETE CASCADE,
  report_json TEXT NOT NULL
);
