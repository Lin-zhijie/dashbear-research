INSERT OR IGNORE INTO guidance_categories(
  id, scope, topic_id, slug, title, description, use_when, task_types_json, status, priority,
  version, created_by, created_by_kind, updated_by, updated_by_kind,
  created_at, updated_at
) VALUES (
  'gcat_full_text_access',
  'global',
  NULL,
  'full_text_access',
  '全文获取与平台观测',
  '全文四层证据、带观测日期的出版平台下载样本记录与下载工具失败边界。',
  '需要下载论文正文 PDF、评估出版平台可用性或核验已下载全文身份时读取。',
  '["full_text_access", "paper_download", "academic_search"]',
  'active',
  85,
  1,
  'system',
  'user-ui',
  'system',
  'user-ui',
  '2026-12-09T00:00:00.000Z',
  '2026-12-09T00:00:00.000Z'
);
