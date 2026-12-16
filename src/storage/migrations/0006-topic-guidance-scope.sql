-- 将科研经验类别扩展为通用和课题专属两种作用域。
-- 旧类别全部视为 global；课题类别必须绑定 topics.id，并在课题内保持 slug 唯一。

PRAGMA defer_foreign_keys = ON;

CREATE TABLE guidance_categories_next (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL CHECK (scope IN ('global', 'topic')),
  topic_id TEXT REFERENCES topics(id) ON DELETE CASCADE,
  slug TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  use_when TEXT NOT NULL,
  task_types_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active', 'disabled', 'archived')),
  priority INTEGER NOT NULL,
  version INTEGER NOT NULL,
  created_by TEXT NOT NULL,
  created_by_kind TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  updated_by_kind TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK ((scope = 'global' AND topic_id IS NULL) OR (scope = 'topic' AND topic_id IS NOT NULL))
);

INSERT INTO guidance_categories_next(
  id, scope, topic_id, slug, title, description, use_when, task_types_json,
  status, priority, version, created_by, created_by_kind, updated_by,
  updated_by_kind, created_at, updated_at
)
SELECT
  id, 'global', NULL, slug, title, description, use_when, task_types_json,
  status, priority, version, created_by, created_by_kind, updated_by,
  updated_by_kind, created_at, updated_at
FROM guidance_categories;

CREATE TABLE guidance_entries_next (
  id TEXT PRIMARY KEY,
  category_id TEXT NOT NULL REFERENCES guidance_categories_next(id),
  slug TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  content_path TEXT NOT NULL,
  task_types_json TEXT NOT NULL,
  stages_json TEXT NOT NULL,
  artifact_types_json TEXT NOT NULL,
  triggers_json TEXT NOT NULL,
  prerequisites_json TEXT NOT NULL,
  acceptance_checks_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active', 'disabled', 'archived')),
  version INTEGER NOT NULL,
  source TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_by_kind TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  updated_by_kind TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(category_id, slug)
);

INSERT INTO guidance_entries_next(
  id, category_id, slug, title, summary, content_path, task_types_json,
  stages_json, artifact_types_json, triggers_json, prerequisites_json,
  acceptance_checks_json, status, version, source, created_by,
  created_by_kind, updated_by, updated_by_kind, created_at, updated_at
)
SELECT
  id, category_id, slug, title, summary, content_path, task_types_json,
  stages_json, artifact_types_json, triggers_json, prerequisites_json,
  acceptance_checks_json, status, version, source, created_by,
  created_by_kind, updated_by, updated_by_kind, created_at, updated_at
FROM guidance_entries;

DROP TABLE guidance_entries;
DROP TABLE guidance_categories;
ALTER TABLE guidance_categories_next RENAME TO guidance_categories;
ALTER TABLE guidance_entries_next RENAME TO guidance_entries;

CREATE UNIQUE INDEX guidance_categories_global_slug_idx
  ON guidance_categories(slug) WHERE scope = 'global';
CREATE UNIQUE INDEX guidance_categories_topic_slug_idx
  ON guidance_categories(topic_id, slug) WHERE scope = 'topic';
CREATE INDEX guidance_categories_topic_idx
  ON guidance_categories(topic_id, status, priority DESC);
CREATE INDEX guidance_entries_category_idx
  ON guidance_entries(category_id, status, updated_at DESC);

ALTER TABLE guidance_queries ADD COLUMN scope TEXT;
ALTER TABLE guidance_queries ADD COLUMN topic_id TEXT;
ALTER TABLE guidance_queries ADD COLUMN entry_id TEXT;
