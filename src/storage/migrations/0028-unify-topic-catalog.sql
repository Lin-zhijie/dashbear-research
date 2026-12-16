DROP INDEX idx_topics_scope_updated;
ALTER TABLE topics DROP COLUMN scope_root;
CREATE INDEX idx_topics_updated ON topics(updated_at DESC, id DESC);
