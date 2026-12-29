# 数据库迁移

| 资产 | 用途 |
|---|---|
| [0001-init-topics.sql](0001-init-topics.sql) | 初始化 Topic、幂等和审计表。 |
| [0002-runs.sql](0002-runs.sql) | 初始化 Run 和 patch 表（保护策略表已由 0024 移除）。 |
| [0003-protection-enforcement.sql](0003-protection-enforcement.sql) | 历史迁移：平台写入保护同步表（已由 0024 移除）。 |
| [0004-guidance-handoff.sql](0004-guidance-handoff.sql) | 初始化经验注册表、查询审计和旧 Run 级交接存储。 |
| [0005-topic-handoff-run-progress.sql](0005-topic-handoff-run-progress.sql) | 初始化课题交接和每个 Run 的进展报告，回填现有 Run，并移除旧 Run 级交接表。 |
| [0006-topic-guidance-scope.sql](0006-topic-guidance-scope.sql) | 为经验类别增加通用 / 课题作用域和课题绑定，并扩展查询审计字段。 |

- [0007-git-lifecycle.sql](0007-git-lifecycle.sql)：工作基线、操作日志与历史提交策略表。

- [0008-protection-inspections.sql](0008-protection-inspections.sql)：历史迁移：课题文件发现与核对快照（已由 0024 移除）。
- [0011-global-git-policy.sql](0011-global-git-policy.sql)：通用提交偏好单行表（已由 0023 随提交能力一并移除）。
- [0012-run-suspension.sql](0012-run-suspension.sql)：为 Run 增加 `suspended_at` 挂起标记与可挂起行的部分索引；只加标记，不新增状态。
- [0016-portable-run-sync.sql](0016-portable-run-sync.sql)：放宽同日序号与未归档 daily bucket 的单机唯一约束，增加 `sync_origin`、`disk_fingerprint` 与 `directory_missing` 以支持跨端自动发现与工作区同步。
- [0017-literature-guidance-category.sql](0017-literature-guidance-category.sql)：v1 新增 `full_text_access` 类别的历史迁移（已在 0018 中收敛收回）。
- [0018-literature-guidance-v2.sql](0018-literature-guidance-v2.sql)：经验体系 v2 收敛，清理 v1 遗留的 13 条 `seed` 碎片条目并收回空的 `full_text_access` 类别，聚焦 `academic_search` 的 6 条内置经验。
- [0019-simplify-run-status.sql](0019-simplify-run-status.sql)：去除 Run 历史遗留的 `completed` / `cancelled` 中间状态，将未归档行统一收敛为 `active`，并同步收敛 `run_progress` 中的历史终态。
- [0020-simplify-run-progress-status.sql](0020-simplify-run-progress-status.sql)：将 `run_progress.status` 彻底收敛为二元（`active` 正常 / `blocked` 阻塞），去除 `not_started` / `in_progress` / `reviewing` 等历史阶段状态并折算既有行。
- [0023-release-commit-management.sql](0023-release-commit-management.sql)：提交移出内核，清理 `kind='commit'` 的操作登记并删除提交策略表；`git_operations` 继续服务 patch 写入。
- [0024-remove-protection.sql](0024-remove-protection.sql)：删除路径权限分级：移除 `protection_policies`、`protection_enforcement_paths`、`protection_inspections` 三张表与 `runs` 的 `policy_version` / `policy_digest` 列。
- [0025-drop-awaiting-kind.sql](0025-drop-awaiting-kind.sql)：删除「待决策」字段 `run_progress.awaiting_kind`，需要用户回答的问题改为直接在对话里问。
- [0026-drop-run-progress-status-and-blockers.sql](0026-drop-run-progress-status-and-blockers.sql)：删除进展的阻塞标记与阻塞项：重建 `run_progress` 去掉 `status`（被 CHECK 约束引用，不能直接删列）与 `blockers_json`，进展只剩描述性事实。
- [0027-drop-run-integrity-status.sql](0027-drop-run-integrity-status.sql)：删除 `run_integrity_status`，内核不再核对归档 manifest 完整性，也不再向上暴露完整性状态。
- [0028-unify-topic-catalog.sql](0028-unify-topic-catalog.sql) 让同一内核的客户端共用课题列表，保留课题和 Run，按更新时间和 ID 建立分页索引。
- [0030-run-report-observations.sql](0030-run-report-observations.sql) 保存本机产出前正文摘要，供报告演化核对。
- [0031-run-creation-intents.sql](0031-run-creation-intents.sql) 记录尚未确认的创建请求，保留中断依据，不回填历史。
- [0032-run-keep-open.sql](0032-run-keep-open.sql) 旧版单任务偏好，后续由 0033 移除。
- [0033-run-activity.sql](0033-run-activity.sql) 按创建、进展与补丁记录回填最近活动时间，移除旧状态字段并建立时间索引。
- [0034-run-cleanup.sql](0034-run-cleanup.sql) 本机清理记录、恢复期限与旧任务的临时材料保护。
