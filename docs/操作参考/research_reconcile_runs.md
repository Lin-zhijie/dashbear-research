# dashbear run reconcile

本文保留业务字段和操作标识，使用 CLI 调用。可用 `dashbear run reconcile --help` 核对选项。

核对课题下 Run 登记、磁盘目录、Git worktree、README 索引和删除痕迹。

## 输入

| 字段 | 类型 | 默认值 | 说明 |
|---|---|---|---|
| `topicId` | `top_<uuid>` | | 课题 ID |
| `dryRun` | boolean | `true` | 只报告不修改 |
| `repairIndexes` | boolean | `false` | 应用时重建父级 README 的受管资产区 |
| `quarantineUnregistered` | boolean | `false` | 应用时把无合法 `run.json` 且不含 worktree 的未登记目录移入 `runs/unregistered/`（绝不隔离带合法 `run.json` 的目录） |
| `syncFromDisk` | boolean | `false` | `dryRun=false` 时强制从工作区磁盘重新同步带合法 `run.json` 的 Run 到本机数据库（不改写工作区文件） |
| `includeTombstoned` | boolean | `false` | 与 `syncFromDisk` 配合使用：是否重新导入本机曾主动删除登记（存在 tombstone）的 Run |
| `reason` | string | `""` | 应用修改的原因，可留空 |

## 权限

- 任何调用方都可以执行，包括 `dryRun=true` 和应用修复；
- 不会自动删除 Run、目录、patch 或 worktree。
- 不会释放 worktree；释放必须逐个调用 `research_release_run_workspace`，确保先保存保全快照。

## 输出

- `counts`：登记、可同步目录、未登记目录、目录缺失、重复 ID 冲突、worktree、索引问题、README 内容问题和 tombstone 数量；
- `unregistered`：没有合法 `run.json` 的未登记普通目录；
- `importable`：包含内核签发合法 `run.json`、尚未在本机登记（或被本机 tombstone 跳过）的目录，不会被 `quarantineUnregistered` 隔离；
- `missingDirectories`：本机已登记但磁盘标准目录中找不到的 Run；
- `duplicateRunIds`：磁盘上存在相同 `run.id` 冲突的目录报告；
- `syncSummary`：当 `dryRun=false` 且 `syncFromDisk=true` 时返回本次同步的导入、迁移、更新与缺失统计；
- `worktrees`：Git 登记的候选 worktree 及脏路径；
- `indexIssues`：README 漏登和失效链接；
- `readmeIssues`：一级资产正确，但仍缺正文、pending 或必需章节的 README；
- `tombstones`：已删除登记的历史痕迹；
- `applied`：实际执行的修复。

## 修复语义

- `repairIndexes`：先写 Run 类型和归档叶级索引，再写父级索引；同一工作区的刷新串行执行，避免并发覆盖。同时修复每个实际 README 的一级资产区：保留有效链接和用途、删除悬空链接、为缺失直接资产追加通用用途，不删除 pending 标记或改写研究正文。
- `quarantineUnregistered`：只移动不含合法 `run.json` 且不含 Git worktree 的目录到 `runs/unregistered/`，不删除内容，也不隔离带合法 `run.json` 的 Run 目录。
- `syncFromDisk`：强制扫描工作区 6 个标准 Run 目录并只读投影进本机 SQLite（传入 `includeTombstoned=true` 可恢复曾删除登记的 Run）。

`indexIssues` 与 `readmeIssues` 分开：前者是可由内核安全修复的资产索引漂移，后者是需要 Agent 或用户补充的内容问题，不能由对账伪造完成状态。

对账用于发现和修复登记偏差，不能把历史 worktree 或未登记目录伪装成正常状态。
