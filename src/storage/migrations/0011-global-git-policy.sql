-- 通用提交偏好独立成表：课题级策略仍按课题存放在 git_policies，通用策略只有一行。
-- 通用记录不绑定任何仓库，分支与验证命令由课题级策略按具体工作区展开。
CREATE TABLE git_global_policy (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  version INTEGER NOT NULL,
  policy_json TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
