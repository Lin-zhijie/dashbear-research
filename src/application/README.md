# 应用层

| 资产 | 用途 |
|---|---|
| [agent-attachment-sync.ts](agent-attachment-sync.ts) | 第一层预览与课题实读、管理端增量修复和后台同步。 |
| [topic-service.ts](topic-service.ts) | 创建、读取、列表和更新课题的用例、幂等和事务。 |
| [run-name.ts](run-name.ts) | Run 目录片段识别和日期序号格式。 |
| [run-reconciliation.ts](run-reconciliation.ts) | 显式对账时只读比对登记和目录元数据。 |
| [run-creation.ts](run-creation.ts) | 按课题互斥创建，确认目录和索引是否可用。 |
| [run-service.ts](run-service.ts) | Run 创建、查询、更新、daily 复用和类型晋升。 |
| [workflow-guidance.ts](workflow-guidance.ts) | 第四层改动引导：Run 类型判断、patch 优先与例外、小改动免 worktree 模板、daily 逐 patch 报告建议。 |
| [guidance-service.ts](guidance-service.ts) | 通用 / 课题经验的动态完整目录 Bootstrap、分类说明、对外设计哲学、边界指令、场景查询、按条目读取、版本化 Markdown、管理写入和查询审计。 |
| [topic-handoff-service.ts](topic-handoff-service.ts) | 课题级交接的转出、读取和原子认领。 |
| [progress-references.ts](progress-references.ts) | 依据登记目录、迁移操作与清单核对进展引用现址，识别外部来源和临时材料。 |
| [run-progress-service.ts](run-progress-service.ts) | 每个 Run 的当前进展报告读取、更新、审计和并发控制。 |
| [workspace-service.ts](workspace-service.ts) | 直接工作区和候选 Git worktree。 |
| [patch-service.ts](patch-service.ts) | patch 创建、验证、应用和反向应用。 |
| [directory-link-impact.ts](directory-link-impact.ts) | 只读推演显式隔离未登记目录时的文档与目标位置，输出受影响的入向、出向相对链接。 |
| [run-settings.ts](run-settings.ts) | 本机临时文件与整条任务的清理设置。 |
| [run-cleanup.ts](run-cleanup.ts) | 预估清理范围，核对保留期、收藏、占用和任务身份。 |
| [run-cleanup-files.ts](run-cleanup-files.ts) | 核对清理路径、引用、磁盘变化和联接。 |
| [run-recovery.ts](run-recovery.ts) | 管理整条任务的本机恢复记录与到期清除。 |
| [readme-service.ts](readme-service.ts) | 主报告演化、结构与成果入口体检，独立核对受管索引。 |
| [report-markdown.ts](report-markdown.ts) | 内核构建使用的 document-kit 纯解析与路径入口。 |
| [research-access.ts](research-access.ts) | 课题权限检查。 |
| [run-access.ts](run-access.ts) | Run 与课题联合权限检查。 |
| [run-files.ts](run-files.ts) | Run 标准目录和 `run.json` 镜像。 |

- [baseline-service.ts](baseline-service.ts)：捕获实际输入、原始字节和暂存来源，保留专用引用。
- [git-service.ts](git-service.ts)：只读展示课题仓库的提交时间线与单个提交；不执行提交、不记录收据。
- [git-journal.ts](git-journal.ts)：持久化 patch 写入与外部落地核对的意图和收据；提交不再登记。

