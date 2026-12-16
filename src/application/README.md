# 应用层

| 资产 | 用途 |
|---|---|
| [topic-service.ts](topic-service.ts) | 创建、读取、列表和更新课题的用例、幂等和事务。 |
| [run-service.ts](run-service.ts) | Run 创建、查询、更新、daily 复用和类型晋升。 |
| [workflow-guidance.ts](workflow-guidance.ts) | 第四层改动引导：Run 类型判断、patch 优先与例外、小改动免 worktree 模板、daily 逐 patch 报告建议。 |
| [guidance-service.ts](guidance-service.ts) | 通用 / 课题经验的动态完整目录 Bootstrap、分类说明、对外设计哲学、边界指令、场景查询、按条目读取、版本化 Markdown、管理写入和查询审计。 |
| [topic-handoff-service.ts](topic-handoff-service.ts) | 课题级交接的转出、读取和原子认领。 |
| [run-progress-service.ts](run-progress-service.ts) | 每个 Run 的当前进展报告读取、更新、审计和冻结边界。 |
| [workspace-service.ts](workspace-service.ts) | 直接工作区和候选 Git worktree。 |
| [patch-service.ts](patch-service.ts) | patch 创建、验证、应用和反向应用。 |
| [archive-service.ts](archive-service.ts) | Run 清单、归档、worktree 关闭和 tmp 清理。 |
| [readme-service.ts](readme-service.ts) | README 内容、必需章节和一级资产索引验证。 |
| [research-access.ts](research-access.ts) | 课题权限检查。 |
| [run-access.ts](run-access.ts) | Run 与课题联合权限检查。 |
| [run-files.ts](run-files.ts) | Run 标准目录和 `run.json` 镜像。 |

- [baseline-service.ts](baseline-service.ts)：捕获实际输入、原始字节和暂存来源，保留专用引用。
- [git-service.ts](git-service.ts)：只读展示课题仓库的提交时间线与单个提交；不执行提交、不记录收据。
- [git-journal.ts](git-journal.ts)：持久化 patch 写入与外部落地核对的意图和收据；提交不再登记。

