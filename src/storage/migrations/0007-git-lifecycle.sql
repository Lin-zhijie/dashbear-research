-- 工作基线、提交授权与操作收据独立于正式分支历史。
CREATE TABLE git_baselines (
 id TEXT PRIMARY KEY, topic_id TEXT NOT NULL REFERENCES topics(id) ON DELETE CASCADE, run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
 head TEXT NOT NULL, branch TEXT NOT NULL, snapshot_commit TEXT NOT NULL, index_tree TEXT NOT NULL,
 manifest_json TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE INDEX git_baselines_run ON git_baselines(run_id, created_at);
CREATE TABLE git_policies (
 topic_id TEXT PRIMARY KEY REFERENCES topics(id) ON DELETE CASCADE, version INTEGER NOT NULL,
 policy_json TEXT NOT NULL, updated_by TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE git_operations (
 id TEXT PRIMARY KEY, topic_id TEXT NOT NULL REFERENCES topics(id) ON DELETE CASCADE, run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
 kind TEXT NOT NULL, operation_key TEXT NOT NULL, state TEXT NOT NULL, payload_json TEXT NOT NULL,
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
 UNIQUE(topic_id, kind, operation_key)
);
