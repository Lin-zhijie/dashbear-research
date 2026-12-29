# MCP 接口总表

主干通过唯一地址 `/mcp` 提供 15 项操作，已挂载插件的 MCP 工具另计。目录省略输出声明，内核仍校验业务结果。低频操作见 [CLI 命令](../CLI.md)。下表为业务字段，摘要返回按各接口的 `view` 或 `detail` 选择。

## 当前工具

| 工具 | 用途 | 输入摘要 | 输出摘要 | 详细说明 |
|---|---|---|---|---|
| `research_get_topic` | 读取课题、按需生成工作台链接 | `topicId`、可选 `link` 和 `includeContinuity` | `traceId`、`topic`、`allowedActions`、可选 `continuity`、`linkCatalog` 或 `link` | [research_get_topic.md](research_get_topic.md) |
| `research_list_topics` | 分页列出已登记课题 | `cursor?`、`limit?`、`status?` | `traceId`、`items`、`nextCursor?` | [research_list_topics.md](research_list_topics.md) |
| `research_create_run` | 预览、创建或复用 Run | `topicId`、`runType`、目标、验收、交付键、工作区模式、课题内幂等键、`previewOnly?` | 预览返回 `preview`、`reused`、`warnings`，创建返回 `run`、`reused`、`workspace?`、`readmes`、`warnings`、`reuseCandidates`、`backlog`、`cleanupPolicy`、`workflowGuidance`、`reportingGuidance?` | [research_create_run.md](research_create_run.md) |
| `research_resume_run` | 按 ID 原地接续 Run | `runId`、`note?`、`claim?` | `run`、`progress`、`cleanupPolicy`、`claimed`、`allowedActions`、`summary`、`warnings?`、`reportingGuidance?` | [research_resume_run.md](research_resume_run.md) |
| `research_get_run` | 读取 Run 治理详情与验收登记来源 | `runId` | `run`、`patches`、`allowedActions`、`readmes`、`summary`、`reportingGuidance?` | [research_get_run.md](research_get_run.md) |
| `research_list_runs` | 检索全部历史，按时间分页 | 课题、类型、搜索、收藏、排序、分页 | 摘要、`allowedActions`、`total`、`stats`、`nextCursor?` | [research_list_runs.md](research_list_runs.md) |
| `research_release_run_workspace` | 保存保全快照并释放候选 worktree | `runId`、`expectedVersion`、`reason` | `run`、`release` | [research_release_run_workspace.md](research_release_run_workspace.md) |
| `research_get_guidance` | 主动读取通用科研经验 | bootstrap、类别、场景、entryId 或 entryIds，可附 topicId 归因 | 目录、哲学、单条或跨类批量正文及缺失原因 | [research_get_guidance.md](research_get_guidance.md) |
| `research_get_run_progress` | 读取任务进展报告 | `runId` | `progress`、只读现址 `references` | [research_get_run_progress.md](research_get_run_progress.md) |
| `research_update_run_progress` | 更新任务进展报告 | Run、进展版本、模式、进展字段、认领和验证声明 | `receipt.progress`、`mirror`、`verification`，按需返回 `reportingGuidance`、`temporaryReferences` | [research_update_run_progress.md](research_update_run_progress.md) |
| `research_prepare_run_workspace` | 按需准备直接或候选工作区 | Run、模式、基线、刷新选项 | 工作区路径、基线和 `cleanupPolicy` | [research_prepare_run_workspace.md](research_prepare_run_workspace.md) |
| `research_create_patch` | 创建最终 patch | Run、来源、路径范围、`releaseWorkspaceAfterCreate?` | `patch`、`validation?`、`workspaceReleased?`、`warnings?` | [research_create_patch.md](research_create_patch.md) |
| `research_validate_patch` | 验证 patch | `runId`、`patchId` | `patch` | [research_validate_patch.md](research_validate_patch.md) |
| `research_apply_patch` | 应用 patch | `runId`、`patchId` | `patch` | [research_apply_patch.md](research_apply_patch.md) |
| `research_reverse_patch` | 反向应用 patch（按相反顺序） | `runId`、`patchId` | `patch` | [research_reverse_patch.md](research_reverse_patch.md) |

## 通用契约

| 资产 | 用途 |
|---|---|
| [README.md](README.md) | 本目录接口总表和维护规则。 |
| [通用结构与错误.md](通用结构与错误.md) | Topic 权威结构、MCP 返回封装、错误码和调用约定。 |

## 接口职责边界

- 课题 MCP 查询登记，课题登记变更由 CLI 完成。Run MCP 管理任务组织、改动引导和 patch 正式化。
- 通用 Run 在同一列表里按最近活动或创建时间排序。已知 ID 直接读取和接续，无需翻到所在页。
- 创建、复用或接续时查看 [`cleanupPolicy`](research_list_runs.md#清理策略)。Run 根 `tmp/` 仅放可重建且无人依赖的内容。
- 提交不由内核执行：内核不提供提交工具、不记录提交收据、不管理提交策略；`research_list_commits` 与 `research_get_commit` 只读展示仓库历史，提交由用户或 Agent 用原生 Git 完成。
- 科研经验、项目事实、课题交接和任务进展是不同信息；经验按任务场景查询，课题交接表达研究的持续接续，任务进展表达 Run 当前做了什么和还差什么。
- 科研经验只维护跨课题复用的通用经验；课题专属的约定、规则和边界由该课题工作区根目录的 `AGENTS.md` 承担。
- 经验管理接口只允许 `user-ui` 调用方，Agent 只能读取；其它接口不要求特定调用方身份。
- `dashbear topic create` 只登记现有工作区，不替用户创建课题根目录；它会写入 `.dashbear/topic-auth.json` 课题授权记录。
- `workspaceRoot` 可以是任意位置的已有目录，须提供绝对路径。详见[登记课题](../操作参考/research_create_topic.md)。
- `research_get_topic` 读取数据库登记，按需查询已装配的插件链接类型。两者均不扫描课题文件。
- MCP 不包装普通文件读写；Agent 继续使用原生文件工具工作。
- 所有正式写操作都有调用方、版本、幂等或审计检查。

## 维护规则

1. 新增工具前先建立独立说明文档，再把入口加入本总表。
2. 修改输入、输出或错误语义时，同时更新对应工具文档、通用结构、Zod schema 和测试。
3. 删除字段或改变语义属于不兼容变更，应新增主版本或新工具名。
4. 工具顺序保持稳定，治理工具使用 `research_<verb>_<resource>`，插件自有工具使用各自前缀（如 `<plugin>_<action>`），主干不硬编码插件工具名。
5. 规划中但尚未实现的接口不能出现在“当前工具”表中。

内核没有路径权限分级：是否新建 Run、走哪类 Run、要不要 patch 与 worktree，都由 Agent 按改动本身判断；判断依据由 `research_create_run` / `research_resume_run` 返回体的 `workflowGuidance` 给出。
