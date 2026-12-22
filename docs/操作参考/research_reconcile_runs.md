# dashbear run reconcile

供需要核实任务登记与实际目录是否一致的维护者使用。运行 `dashbear run reconcile --topic-id <课题ID> --json` 查看本次事实。默认不执行同步、迁移或修复。可用 `dashbear run reconcile --help` 核对选项。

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
- `applied` 逐项记录实际修复，隔离发现受影响链接或未核查路径时，动作字符串附带 `linkImpact` 的入向、出向与未核查数量。
- `linkImpact` 汇总本次隔离的 `incoming`、`outgoing` 及可选的 `unchecked`。清单项包含源文件搬迁前后位置、行号、原目标和建议路径。没有发现时省略，预演不做此检查。

## 如何理解只读结果

默认核对六类标准目录、登记路径、便携镜像和父级索引，不使用上次同步结果代替本次检查。CLI 不刷新缺失标记，不触发自动归档，不对目录内容或归档清单做哈希验收。

| 观察结果 | 依据及处理 |
|---|---|
| `pendingCreations` | 当前尚未确认创建的 Run ID 与路径，可能仍在写入或已经中断。核对不核销预留、不生成成功回执。 |
| `missingDirectories` | 登记目录返回 ENOENT。列出状态、路径、交付键、缓存标志及同名登记 `sameTitle`。先核查挂载与备份。 |
| `inaccessible` | 路径不可读、类型异常或 Git 不可核对，包含路径及原因。报告文件被拒绝访问时保留错误码，不据此认定正文不完整。先恢复访问再判断。 |
| `indexIssues` | 父索引漏项或失效链接，含路径、缺失资产及悬空链接。正文待填写不代表所有链接失效。 |
| `identityConflicts`、`duplicateRunIds` | 登记和 run.json 的 ID、路径、类型、状态、编号或交付键冲突，或同一 ID 出现在多个实存目录。来源机的课题 ID 与绝对路径不参与跨端比较。 |
| `metadataIssues`、`nameIssues` | 镜像缺失、格式异常、缺失缓存过期，或名称出现重复日期序号。 |
| `preview` | 只读建议和所选选项的预演。`applied` 为空。预演不会替用户作恢复或合并决定。 |

核对时分开列出登记 `status`、目录类别对应的 `directoryStatus` 和镜像原始声明 `disk.declaredStatus`。例如在归档目录里声明 active 会报冲突，哪怕跨端同步投影的 `disk.status` 仍是 archived。历史 completed、cancelled 以及未声明状态的旧归档沿用既有兼容规则。目录名去掉自身编号后，按创建端相同的完整前缀规则检查，形如 2026-02-01-09-30 的时间标题不算双日期。

例如 09 的双日期目录已消失但登记仍活跃，10 标题相同且交付键不同。09 的缺失、10 的独立身份及可能失效的链接分别列出。同名不能证明历史迁移，两条均保留，不补目录、不关联、不改状态。显式修复仍须单独选择下列操作。

## 修复语义

- `repairIndexes`：先写 Run 类型和归档叶级索引，再写父级索引；同一工作区的刷新串行执行，避免并发覆盖。同时修复每个实际 README 的一级资产区：保留有效链接和用途、删除悬空链接、为缺失直接资产追加通用用途，不删除 pending 标记或改写研究正文。
- `quarantineUnregistered`：只移动不含合法 `run.json` 且不含 Git worktree 的目录到 `runs/unregistered/`，不删除内容，也不隔离带合法 `run.json` 的 Run 目录。执行 `dashbear run reconcile --apply --quarantine-unregistered` 时，按实际目标推演课题根 README、已登记的其他活跃 Run 文档指向该目录的链接，以及该目录内 Markdown 指向外部材料的相对链接。隔离保留源目录的 tmp。核查失败只提示，不阻止搬迁，不代改正文。
- `syncFromDisk`：强制扫描工作区 6 个标准 Run 目录并只读投影进本机 SQLite（传入 `includeTombstoned=true` 可恢复曾删除登记的 Run）。

`indexIssues` 与 `readmeIssues` 分开：前者是可由内核安全修复的资产索引漂移，后者是需要 Agent 或用户补充的内容问题，不能由对账伪造完成状态。

对账用于发现和修复登记偏差，不能把历史 worktree 或未登记目录伪装成正常状态。
