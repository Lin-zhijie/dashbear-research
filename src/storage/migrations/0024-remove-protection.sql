-- 权限分级已移出内核：不再有保护策略、路径级别，也没有由级别驱动的正式化路径。
-- Run 类型与是否走 patch 改由 Agent 在第四层引导下判断。
DROP TABLE IF EXISTS protection_enforcement_paths;
DROP TABLE IF EXISTS protection_inspections;
DROP TABLE IF EXISTS protection_policies;

ALTER TABLE runs DROP COLUMN policy_version;
ALTER TABLE runs DROP COLUMN policy_digest;
