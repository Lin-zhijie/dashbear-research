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
| `patches` | 该 Run 的 patch 摘要 |
| `allowedActions` | 当前状态建议可调用的工具 |
| `readmes` | 实际存在目录的 README 必需章节、一级资产、缺失项和完成状态 |
| `summary` | 队列、健康度、关注原因、进展计数、patch、候选工作区、README 和关闭清单 |
| `reportingGuidance` | 可选；仅当 Run 处于 `active` 且任务报告（`README.md`）尚未完成时按收敛条件返回，含 `scenario`（`new-run` 两次写作 / `existing-run` 一次写作）、`writeCount`、`reportPhases`、`appendPolicy`、`reportContentContract` 与双层职责；README 完整后自动省略 |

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

调用方应根据 `readmes` 中的 `assets` 和 `missingAssets` 更新 README，不能只删除 pending 标记。

尚未创建的按需目录不会出现在 `readmes` 中。Agent 首次创建 `docs/`、`inputs/`、`evidence/`、`artifacts/`、`patches/`、`releases/` 或 `tmp/` 后，再次读取 Run 会得到对应 README 任务。

管理台和 Agent 应以 `allowedActions` 决定按钮或后续工具是否可用，不应仅根据 `status` 猜测。

可能返回 `RUN_NOT_FOUND` 或 `TOPIC_NOT_FOUND`。
