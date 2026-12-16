-- 提交由用户/Agent 用原生 git 完成：内核不再维护提交策略、提交意图与发布收据。
-- git_operations 保留给 patch 应用等文件写入操作，只清理 kind = 'commit' 的历史登记。
DELETE FROM git_operations WHERE kind = 'commit';
DROP TABLE IF EXISTS git_global_policy;
DROP TABLE IF EXISTS git_policies;
