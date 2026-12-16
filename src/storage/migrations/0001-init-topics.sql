CREATE TABLE topics (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  goal TEXT NOT NULL,
  workspace_root TEXT NOT NULL,
  workspace_realpath TEXT NOT NULL,
  workspace_key TEXT NOT NULL,
  scope_root TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active', 'archived')),
  version INTEGER NOT NULL CHECK (version >= 1),
  owner_kind TEXT NOT NULL CHECK (owner_kind IN ('external-agent', 'dsh-session', 'user-ui')),
  owner_id TEXT NOT NULL,
  preferences_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX idx_topics_active_workspace
  ON topics(workspace_key)
  WHERE status = 'active';

CREATE INDEX idx_topics_scope_updated
  ON topics(scope_root, updated_at DESC, id DESC);

CREATE TABLE idempotency_records (
  caller_id TEXT NOT NULL,
  tool_name TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  response_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (caller_id, tool_name, idempotency_key)
);

CREATE TABLE audit_events (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id TEXT NOT NULL UNIQUE,
  trace_id TEXT NOT NULL,
  caller_id TEXT NOT NULL,
  caller_kind TEXT NOT NULL,
  action TEXT NOT NULL,
  topic_id TEXT,
  from_version INTEGER,
  to_version INTEGER,
  input_digest TEXT NOT NULL,
  details_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_audit_topic_sequence
  ON audit_events(topic_id, sequence DESC);
