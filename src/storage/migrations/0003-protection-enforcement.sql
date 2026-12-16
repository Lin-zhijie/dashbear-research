CREATE TABLE protection_enforcement_paths (
  topic_id TEXT NOT NULL REFERENCES topics(id),
  path TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('file', 'directory')),
  access TEXT NOT NULL CHECK (access IN ('patch-required', 'kernel-managed')),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (topic_id, path)
);

CREATE INDEX idx_protection_enforcement_topic
  ON protection_enforcement_paths(topic_id, path);
