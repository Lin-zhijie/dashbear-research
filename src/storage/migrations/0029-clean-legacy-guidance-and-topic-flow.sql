-- 清理主干遗留空占位分类、移除已迁入文献台插件的内置文献 Playbook，
-- 重命名默认通用分类为「我的经验」（保留用户手动编辑过的分类），并为按课题隔离的 AI 学习轨迹补建索引。

-- 1. 仅删除仍为 builtin（未被用户覆写）的文献调研 Playbook，确保主干 100% 领域无关。
DELETE FROM guidance_entries
WHERE id = 'gent_wf_literature_survey'
  AND source = 'builtin';

-- 2. 仅在 0 条目时安全清理 7 个历史空占位分类，绝不删除包含用户经验的分类。
DELETE FROM guidance_categories
WHERE id IN (
  'gcat_academic_search',
  'gcat_literature_review',
  'gcat_experiment_analysis',
  'gcat_paper_writing',
  'gcat_ppt_creation',
  'gcat_proposal_writing',
  'gcat_review'
)
  AND NOT EXISTS (
    SELECT 1 FROM guidance_entries e WHERE e.category_id = guidance_categories.id
  );

-- 3. 仅当 gcat_general 仍为系统维护（updated_by = 'system'）时升级为「我的经验」，绝不覆盖用户改名。
UPDATE guidance_categories
SET
  title = '我的经验',
  description = '用户个人积累的跨课题经验、写作口味、避坑法则与自定义指导。',
  use_when = '执行相关任务前优先核对用户个人经验与习惯约束。'
WHERE id = 'gcat_general'
  AND updated_by = 'system';

-- 4. guidance_queries.topic_id 已于 0006-topic-guidance-scope.sql 创建；补建按课题查询轨迹的索引。
CREATE INDEX IF NOT EXISTS guidance_queries_topic_idx
  ON guidance_queries(topic_id, created_at DESC);
