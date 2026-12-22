# research_list_runs

按课题、Run 类型、状态、治理队列和搜索词分页列出 Run。列表直接返回治理摘要，避免管理台逐条读取进展造成 N+1 请求。

## 输入

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `topicId` | `top_<uuid>` | 否 | 只列出指定课题 |
| `view` | enum | 否 | `/mcp` 默认 `summary`（目标和下一步可截断并带标记，保留队列、关注原因、分页与计数）。也支持 `full`、`navigation` 和 `counts` |
| `runType` | enum | 否 | `explore`、`change`、`daily` |
| `status` | enum | 否 | `active`、`archived` |
| `queue` | enum | 否 | `unlanded`、`active`、`suspended`、`archived`、`unregistered` |
| `search` | string | 否 | 匹配标题、目标、slug、标签和分类，最多 200 字符 |
| `includeArchived` | boolean | 否 | 默认 `true`；管理台默认通过队列隔离归档，而不是把归档混入执行列表 |
| `cursor` | string | 否 | 上一页返回的不透明游标 |
| `limit` | integer | 否 | 1 至 100，默认 20 |
| `favorite` | boolean | 否 | `true` 只看收藏、`false` 只看未收藏；省略时不过滤。收藏是独立查看标记，不影响任何队列归属 |

### 选择返回内容

创建中的预留仅供 [只读核对](../操作参考/research_reconcile_runs.md) 查看，列表、计数、复用建议和自动清扫均排除这些记录。启动和列表同步只对扫描前已发布的任务判断缺失，跨过发布的旧观察不能回写为缺失。后续扫描仍能发现真实缺失及恢复，不补建目录。

三种视图共用同步、超时清扫、筛选、队列判定和计数。均不检查漂移。

- `full` 只对返回页计算完整治理摘要。`items[].acceptanceHistory` 与[单条读取](research_get_run.md)的同名字段含义一致。
- `navigation` 返回 `items[].queue` 和 `items[].run` 的导航字段，包括 ID、课题 ID、标题、类型、状态、目录、相对目录、版本、收藏、归档类别、处置、最后活动时间、候选状态和补丁总数 `patchCount`（含所有状态，无补丁时为 0）。按 `nextCursor` 取后续页。此视图不返回补丁明细、体检、进展和允许动作。
- `counts` 返回 `queueCounts` 与 `total`，`items` 为空，无下一页。

## 治理队列

队列只表达“下一步该由谁做什么”，不建立第二套状态机。队列由内核计算：AI 不声明任何状态，队列只取决于 patch 是否落地与最后活动时间。判定顺序自上而下，命中即停：

| 队列 | 含义 | 判定 |
|---|---|---|
| `archived` | 已归档 | 已归档即命中；归档是纯迁移，不再核对 manifest 完整性 |
| `suspended` | 已挂起 | 已写入挂起标记，视为断点 |
| `unlanded` | 未落地 | 存在未应用 patch（状态为 `created`、`validated` 或 `reversed`） |
| `active` | 活跃中 | 没有未应用 patch |
| `unregistered` | 未登记目录 | 磁盘上存在没有 Run 登记的目录，由 `dashbear run reconcile` 的对账结果提供 |

没有「待决策」队列，进展里也没有状态或阻塞字段：需要用户回答的问题直接在对话里问，不落在 Run 上，卡点写进摘要或下一步即可。因此不存在任何由 AI 声明、需要事后取消的标记，队列归属只取决于 patch 是否落地。

后像漂移不改变落地状态。完整列表中的 `patches.driftChecked` 和 `signals.baseDrift.checked` 为 false，零值不表示已确认无漂移。需要检查时，针对单个任务调用 `research_get_run(checkDrift=true)`。

队列不再有独立的“需处理”或“可归档”类：README 漂移、候选工作区残留、提交操作阻塞等异常只出现在 `attentionReasons` 与 `health` 中，不单独成队列。Run 不再设置 `completed` / `cancelled` 中间状态，所有未归档 Run 统一为 `active`。

## 输出

- 默认视图的 `items` 为 Run 治理摘要数组，含 `run`、`queue`、`health`、`attentionReasons`、`signals`、`suspended`、`suspendedAt`、`idleHours`、`lastActivityAt`、`nextAction`、`syncOrigin`、`directoryMissing`、进展计数、patch、工作区、README、体检清单和 `allowedActions`。
- `signals` 包含 `overlappingPaths`（与其他未归档 Run 共有的改动路径）、`activeCallers`（最近 24 小时活跃调用方数）、`archiveUrgency` 和 `reasons`。列表不以基线漂移计算紧迫度。显式检查单个任务时，若有可核对的活跃基线，`baseDrift.checked` 为真，并提供 `baseCommit`、`head`、`commits`、`drifted`。这些信号只作建议。
- `nextCursor`：还有下一页时返回。
- `total`：当前队列和筛选条件下的总数；
- `queueCounts`：同一课题、类型、状态和搜索条件下各已登记队列的数量。

`unregistered` 不是数据库中的 Run 登记；该队列由 `dashbear run reconcile` 的磁盘对账结果提供。管理台在“未登记目录”队列按课题调用只读对账。

## 工作区自动增量同步

读取前会先对目标课题做一次只读增量同步（基于元数据文件 `stat` 指纹，无变化时直接短路）：

- 扫描 `runs/{change,explore,daily}` 与 `runs/archive/{adopted,lessons,daily}`，只导入或刷新带内核签发合法 `run.json` 的目录（同时还原 `progress.json`、`patches/*.json` 与归档完整性校验），绝不改写任何工作区文件；
- 同一 `run.id` 在远端迁移（例如从活跃区归档或从归档区拉起）时，按 `run.id` 原地更新本机记录；
- 尊重本机 `run_tombstones`，默认不复活主动删除登记的 Run；
- 磁盘目录暂时消失（如切换 Git 分支）时不删本机记录，只标记 `directoryMissing: true` 并输出 `RUN_DIRECTORY_MISSING`；
- 仅通过同步导入、尚未在本机发生写操作或拉起接手的活跃 Run（`syncOrigin: "imported"`）不参与后续的过期挂起与自动归档清扫，避免只读浏览改脏 Git 工作区；本机显式写入或 `research_resume_run` 后自动转为 `local`。

## 常驻任务

摘要、导航和完整列表中的 `items[].run.keepOpen` 表示任务是否常驻。开启后，内核在启动和读取列表时均跳过该任务的自动挂起与自动归档。它仍按补丁情况出现在活跃或未落地队列。手动归档会清除常驻。切换方法见 [dashbear run update](../操作参考/research_update_run.md)。

## 过期挂起

读取列表时，内核对未开启常驻的任务检查是否需要挂起。

- 判定：距离 `lastActivityAt` 超过内核挂起阈值（缺省 72 小时，见「后台维护阈值」）、没有排在未来的 `nextCheckAt`，且队列是 `unlanded`（未落地）；
- 动作：若存在独享 worktree，先自动生成正式 patch（标题「挂起前自动保全」，状态 `created`），再由内核保存保全快照并删除 worktree；随后写入 `suspendedAt` 标记，不改变 Run 版本；
- 影响：Run 状态不变，队列变为 `suspended`，`attentionReasons` 含 `AUTO_SUSPENDED`；挂起不阻止任何写操作；
- 解除：任何真实活动（更新进展、创建/校验/应用 patch、Git 提交、元数据更新）或 `research_resume_run` 都会清除标记；
- 日志：每次挂起写入内核运行日志 `run.suspended`（含 `idleHours`、`patchId`、`releasedWorkspace`），与管理台首页同一条流；
- 因为读取可能写入挂起标记，本工具不再声明为纯只读（`readOnlyHint: false`）。

## 自动归档

读取列表时，内核对未开启常驻的任务检查是否需要归档。

- 判定：队列是 `active`（没有未应用 patch）、没有挂起标记，且 `lastActivityAt` 距今超过自动归档阈值（缺省 24 小时，见「后台维护阈值」）；
- 动作：由内核按类别归档，处置未定时 `daily` 归 `daily`、其余归 `adopted`；归档是纯迁移，不交付、不提交；
- 影响：队列变为 `archived`，manifest 与完整性按归档流程生成；
- 不适用：`unlanded` 的 Run 不由无人值守流程收走，它们满挂起阈值后停在挂起等待处理；
- 日志：成功写入 `run.auto_archived`，失败写入 `run.auto_archive_failed`；单个 Run 失败不影响其他 Run，也不让调用方失败。

## 后台维护阈值

挂起与自动归档默认值由管理台「外观与通用 → Run 设置」维护，初始值见下表。课题工作区的 `.dashbear/governance.json` 可覆盖本机默认值。

| 字段 | 调节的时机 | 缺省 |
|---|---|---|
| `suspendAfterHours` | 未落地（`unlanded`）的 Run 空闲多久后写入挂起标记 | 72 小时 |
| `autoArchiveAfterHours` | 活跃池（`active`）里的 Run 静止多久后由内核自动归档 | 24 小时 |

取值必须是 1 到 8760 之间的数字；未写的字段保持缺省。文件不存在、读不到或内容非法时回退本机默认值，并把原因写进内核运行日志 `governance.config_invalid`。

阈值只调节后台维护时机：它不参与任何门禁判断，不阻止任何写操作，也不改变 `nextAction` 之外的任何结论；覆盖生效后 `nextAction` 会给出实际生效的阈值。阈值按工作区缓存 30 秒，修改后最迟半分钟内生效。

定期清理归档由内核独立调度，读取列表不会触发删除。开关和保留天数见[管理台](../管理台.md)。

不指定课题时，查询涵盖本机内核已登记的全部课题。
