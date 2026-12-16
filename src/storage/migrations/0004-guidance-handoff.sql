CREATE TABLE guidance_registry (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  version INTEGER NOT NULL,
  updated_at TEXT NOT NULL
);

INSERT INTO guidance_registry(singleton, version, updated_at)
VALUES (1, 1, '2026-12-03T00:00:00.000Z');

CREATE TABLE guidance_categories (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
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
  updated_at TEXT NOT NULL
);

CREATE TABLE guidance_entries (
  id TEXT PRIMARY KEY,
  category_id TEXT NOT NULL REFERENCES guidance_categories(id),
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

CREATE INDEX guidance_entries_category_idx
  ON guidance_entries(category_id, status, updated_at DESC);

CREATE TABLE guidance_queries (
  id TEXT PRIMARY KEY,
  caller_id TEXT NOT NULL,
  caller_kind TEXT NOT NULL,
  category TEXT NOT NULL,
  task_type TEXT,
  stage TEXT,
  artifact_type TEXT,
  query_text TEXT,
  returned_entry_ids_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE guidance_audit (
  id TEXT PRIMARY KEY,
  caller_id TEXT NOT NULL,
  caller_kind TEXT NOT NULL,
  entity_kind TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  action TEXT NOT NULL,
  from_version INTEGER,
  to_version INTEGER NOT NULL,
  details_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE handoffs (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('pending', 'claimed')),
  summary TEXT NOT NULL,
  state_json TEXT NOT NULL,
  target_role TEXT,
  created_by TEXT NOT NULL,
  created_by_kind TEXT NOT NULL,
  claimed_by TEXT,
  claimed_by_kind TEXT,
  claimed_at TEXT,
  version INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX handoffs_run_idx
  ON handoffs(run_id, status, created_at DESC);

INSERT INTO guidance_categories(
  id, slug, title, description, use_when, task_types_json, status, priority,
  version, created_by, created_by_kind, updated_by, updated_by_kind,
  created_at, updated_at
) VALUES
  (
    'gcat_general', 'general', '通用科研工作方法',
    '跨任务通用的研究判断、证据、验证和交付规范。',
    '开始任何实质科研任务时先读取；具体任务经验不足时作为基础规范。',
    '["general"]', 'active', 100, 1,
    'system', 'user-ui', 'system', 'user-ui',
    '2026-12-03T00:00:00.000Z', '2026-12-03T00:00:00.000Z'
  ),
  (
    'gcat_academic_search', 'academic_search', '学术检索',
    '检索策略、来源覆盖、筛选、去重和查全查准检查。',
    '需要找文献、核对来源、补充证据或设计检索式时读取。',
    '["academic_search", "literature_search"]', 'active', 90, 1,
    'system', 'user-ui', 'system', 'user-ui',
    '2026-12-03T00:00:00.000Z', '2026-12-03T00:00:00.000Z'
  ),
  (
    'gcat_literature_review', 'literature_review', '文献综述',
    '文献组织、路线比较、证据矩阵、争议识别和综述写作规范。',
    '需要从一组文献形成研究现状、问题图谱或综述时读取。',
    '["literature_review", "literature_review_writing"]', 'active', 80, 1,
    'system', 'user-ui', 'system', 'user-ui',
    '2026-12-03T00:00:00.000Z', '2026-12-03T00:00:00.000Z'
  ),
  (
    'gcat_experiment_analysis', 'experiment_analysis', '实验与分析',
    '实验设计、数据处理、统计判断、复现和结果边界。',
    '设计实验、处理数据、解释指标或分析失败原因时读取。',
    '["experiment", "experiment_analysis", "data_analysis"]', 'active', 70, 1,
    'system', 'user-ui', 'system', 'user-ui',
    '2026-12-03T00:00:00.000Z', '2026-12-03T00:00:00.000Z'
  ),
  (
    'gcat_paper_writing', 'paper_writing', '论文写作',
    '论文论证、结构、引用、图表叙事、修改和投稿材料规范。',
    '撰写、重构或审阅论文正文和投稿材料时读取。',
    '["paper_writing", "manuscript", "academic_writing"]', 'active', 60, 1,
    'system', 'user-ui', 'system', 'user-ui',
    '2026-12-03T00:00:00.000Z', '2026-12-03T00:00:00.000Z'
  ),
  (
    'gcat_ppt_creation', 'ppt_creation', 'PPT 与学术汇报',
    '汇报故事线、图表选择、版式、模板、讲稿和渲染检查规范。',
    '制作论文汇报、组会、答辩、项目汇报或学术 PPT 时读取。',
    '["ppt_creation", "presentation", "academic_presentation"]', 'active', 50, 1,
    'system', 'user-ui', 'system', 'user-ui',
    '2026-12-03T00:00:00.000Z', '2026-12-03T00:00:00.000Z'
  ),
  (
    'gcat_proposal_writing', 'proposal_writing', '申请书写作',
    '科学问题、创新点、研究内容、技术路线、可行性和预算论证。',
    '撰写或修改基金申请书、项目建议书和研究计划时读取。',
    '["proposal_writing", "grant_writing", "research_proposal"]', 'active', 40, 1,
    'system', 'user-ui', 'system', 'user-ui',
    '2026-12-03T00:00:00.000Z', '2026-12-03T00:00:00.000Z'
  ),
  (
    'gcat_review', 'review', '审阅与批评',
    '技术审阅、证据审计、风险识别、审稿意见和修改边界。',
    '需要审查代码、研究方案、论文、图表、申请材料或产物质量时读取。',
    '["review", "code_review", "manuscript_review", "quality_audit"]', 'active', 30, 1,
    'system', 'user-ui', 'system', 'user-ui',
    '2026-12-03T00:00:00.000Z', '2026-12-03T00:00:00.000Z'
  );
