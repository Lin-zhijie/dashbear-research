# research_get_run

按 ID 读取 Run 元数据、patch、治理摘要、关闭清单和允许动作。

`/mcp` 可传 `detail="summary" | "full"`，默认摘要。摘要保留关键异常和条件式报告引导，将非本连接的可用操作列入 `cliActions`。完整治理字段见下表。

## 输入

| 字段 | 类型 | 必填 |
|---|---|---|
| `runId` | `run_<uuid>` | 是 |
| `checkDrift` | boolean，默认 `false`。需要核对基线与已应用 patch 后像时传 `true` | 否 |

## 输出

| 字段 | 说明 |
|---|---|
| `run` | Run 元数据、状态、类型、目录、版本和候选工作区 |
| `run.keepOpen` | 本任务是否常驻。开启后跳过自动挂起和自动归档，仍可手动归档。 |
| `patches` | 该 Run 的 patch 摘要 |
| `allowedActions` | 当前状态建议可调用的工具 |
| `readmes` | 受管索引和主报告状态。主报告的 `report` 提供产物目录、标题数、有效入口数和发现项 |
| `summary` | 队列、健康度、关注原因、进展计数、patch、候选工作区、README 和关闭清单 |
| `reportingGuidance` | 可选；仅当 Run 处于 `active` 且任务报告（`README.md`）尚未完成时按收敛条件返回，含 `scenario`（`new-run` 两次写作 / `existing-run` 一次写作）、`writeCount`、`reportPhases`、`appendPolicy`、`reportContentContract` 与双层职责；README 完整后自动省略 |

### 验收条件何时登记

摘要与完整结果都保留 `run.acceptance` 原数组和 `summary.acceptanceHistory`。后者的 `state` 取 `missing`（未登记）、`original`（只有原记录）、`supplemented`（仅事后补记）或 `both`（两者并存），`detail` 说明条数和登记性质。

- `original` 为空时为 null。否则 `criteria` 为原条件，只有同课题同 Run 的创建审计与数组一致时才标记 `origin=creation`。旧记录无对应审计时标记 `unknown`，不以创建日期推算登记时间。
- `additions` 按登记顺序列出各次[补记](../操作参考/research_update_run.md)的 `criterion` 和 `source`。来源是调用方提供的定位线索，引用早期计划仍属事后补记。
- 两类记录的 `recordedAt` 是内核登记时间，`callerId` 和 `callerKind` 来自当次认证，未知值为 null。共用凭据只能识别到调用方。登记事实来自本机审计，仅复制任务文件不会重建审计。

`summary` 的关键字段：

- `queue`：`unlanded`、`active`、`suspended`、`archived`、`unregistered`；各队列的判定见 `research_list_runs`；
- `suspended` / `suspendedAt` / `idleHours`：是否被内核挂起、挂起时间与距离最近一次真实活动的小时数；
- `health`：`healthy`、`warning`、`critical`；
- `attentionReasons`：稳定的机器原因码；
- `nextAction`：面向用户的一行行动建议；
- `checklist`：关闭或归档前的体检项，每项给出 `pass`、`warning`、`fail`；它是提示，不阻止归档；
- `signals`：并发与漂移信号，只调节归档时机，不构成任何操作的前置条件；字段说明见 `research_list_runs`；
- `patches.unlanded`：未落地 patch 数量（状态为 `created`、`validated` 或 `reversed`）；
- 普通读取不运行漂移检查。`patches.driftChecked` 和 `signals.baseDrift.checked` 分别说明后像、基线是否完整核对。未请求、缺少依据或检查失败时对应标记为 false。此时零值或空数组不代表已经确认无漂移。
- 显式核对后，`patches.drifted` 和 `patches.driftedPatchIds` 为发现的后像漂移数量和 ID。漂移不改变落地状态，回退前仍会现场核对。
- `workspace.dirtyPaths` / `uncoveredPaths`：独享 worktree 脏路径及未被登记 patch 覆盖的路径；
- `syncOrigin`：`local`（本机创建或已接手）或 `imported`（仅由工作区只读同步导入）；
- `directoryMissing`：磁盘标准目录中当前是否找不到该 Run 目录（为 `true` 时 `attentionReasons` 含 `RUN_DIRECTORY_MISSING`）。

按 `runId` 查不到本机记录时，会先对全部已登记课题执行一次轻量工作区增量同步后再查询，便于直接接手远端新拉取的 Run。

该接口只读；实际文件由 Agent 使用普通文件工具读取。

主报告以自由叙事解释问题、结果、依据和边界。读取本地活跃 Run、拉起或更新进展时，可在产出前留存首次有效正文摘要。没有基线不推断报告未演化，不以列表、归档预演或已产出后的文字回填早期基线。

`readmes[].report` 中 `evolution` 为 `unobserved`（尚无可比记录）、`unchanged` 或 `changed`，只反映正文摘要比较结果。`outputDirectories` 记录 `docs/`、`artifacts/`、`evidence/` 中有实质文件的目录，`sectionCount` 统计二、三级标题，`linkedOutputs` 统计已链接的不同实质文件。`findings` 提醒正文与初稿相同、缺少大纲或没有有效成果入口等事实。`danglingAssets` 单列失效链接。体检不判断研究结论真伪，不要求子目录 README，也不阻止归档。

管理台和 Agent 应以 `allowedActions` 决定按钮或后续工具是否可用，不应仅根据 `status` 猜测。

可能返回 `RUN_NOT_FOUND` 或 `TOPIC_NOT_FOUND`。
