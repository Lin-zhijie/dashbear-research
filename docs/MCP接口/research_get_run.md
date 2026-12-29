# research_get_run

按 ID 读取 Run 元数据、patch、进展摘要、检查项和允许动作。

`/mcp` 可传 `detail="summary" | "full"`，默认摘要。摘要保留关键异常和条件式报告引导，将非本连接的可用操作列入 `cliActions`。完整治理字段见下表。

## 输入

| 字段 | 类型 | 必填 |
|---|---|---|
| `runId` | `run_<uuid>` | 是 |
| `checkDrift` | boolean，默认 `false`。需要核对基线与已应用 patch 后像时传 `true` | 否 |

## 输出

| 字段 | 说明 |
|---|---|
| `run` | Run 元数据、类型、目录、版本和候选工作区 |
| `run.createdAt`、`run.lastActivityAt` | 创建时间和最近活动时间，含义与[任务列表](research_list_runs.md)相同。 |
| `patches` | 该 Run 的 patch 摘要 |
| `allowedActions` | 可用操作 |
| `readmes` | 受管索引和主报告状态。主报告的 `report` 提供产物目录、标题数、有效入口数和发现项 |
| `summary` | 关注原因、进展计数、补丁、候选工作区、README 和检查项 |
| `reportingGuidance` | 可选；仅当任务报告（`README.md`）尚未完成时按收敛条件返回，含 `scenario`（`new-run` 两次写作 / `existing-run` 一次写作）、`writeCount`、`reportPhases`、`appendPolicy`、`reportContentContract` 与双层职责；README 完整后自动省略 |

### 验收条件何时登记

摘要与完整结果都保留 `run.acceptance` 原数组和 `summary.acceptanceHistory`。后者的 `state` 取 `missing`（未登记）、`original`（只有原记录）、`supplemented`（仅事后补记）或 `both`（两者并存），`detail` 说明条数和登记性质。

- `original` 为空时为 null。否则 `criteria` 为原条件，只有同课题同 Run 的创建审计与数组一致时才标记 `origin=creation`。旧记录无对应审计时标记 `unknown`，不以创建日期推算登记时间。
- `additions` 按登记顺序列出各次[补记](../操作参考/research_update_run.md)的 `criterion` 和 `source`。来源是调用方提供的定位线索，引用早期计划仍属事后补记。
- 两类记录的 `recordedAt` 是内核登记时间，`callerId` 和 `callerKind` 来自当次认证，未知值为 null。共用凭据只能识别到调用方。登记事实来自本机审计，仅复制任务文件不会重建审计。

`summary` 的关键字段：

- `lastActivityAt` 和 `idleHours` 表示最近活动时间和已过去的小时数。
- `attentionReasons`：稳定的机器原因码；
- `nextAction`：面向用户的一行行动建议；
- `checklist` 按项给出 `pass`、`warning` 或 `fail`，用于诊断。
- `signals` 提供 `overlappingPaths`、`activeCallers` 和 `baseDrift` 等并发与漂移信息。
- `patches` 分别给出 `total`、`created`、`validated`、`applied` 和 `reversed` 数量。
- 普通读取不运行漂移检查。`patches.driftChecked` 和 `signals.baseDrift.checked` 分别说明后像、基线是否完整核对。未请求、缺少依据或检查失败时对应标记为 false。此时零值或空数组不代表已经确认无漂移。
- 显式核对后，`patches.drifted` 和 `patches.driftedPatchIds` 为发现的后像漂移数量和 ID。漂移不改变落地状态，回退前仍会现场核对。
- `workspace.dirtyPaths` / `uncoveredPaths`：独享 worktree 脏路径及未被登记 patch 覆盖的路径；
- `syncOrigin`：`local`（本机创建或已接手）或 `imported`（仅由工作区只读同步导入）；
- `directoryMissing`：磁盘标准目录中当前是否找不到该 Run 目录（为 `true` 时 `attentionReasons` 含 `RUN_DIRECTORY_MISSING`）。

按 `runId` 查不到本机记录时，会先对全部已登记课题执行一次轻量工作区增量同步后再查询，便于直接接手远端新拉取的 Run。

该接口只读；实际文件由 Agent 使用普通文件工具读取。

主报告以自由叙事解释问题、结果、依据和边界。读取本地 Run、接续或更新进展时，可在产出前留存首次有效正文摘要。没有基线不推断报告未演化，不以列表或已产出后的文字回填早期基线。

`readmes[].report` 中 `evolution` 为 `unobserved`（尚无可比记录）、`unchanged` 或 `changed`，只反映正文摘要比较结果。`outputDirectories` 记录 `docs/`、`artifacts/`、`evidence/` 中有实质文件的目录，`sectionCount` 统计二、三级标题，`linkedOutputs` 统计已链接的不同实质文件。`findings` 提醒正文与初稿相同、缺少大纲或没有有效成果入口等事实。`danglingAssets` 单列失效链接。体检不判断研究结论真伪，不要求子目录 README。检查结果不限制接续。

根据 `allowedActions` 和 `cliActions` 选择后续操作。实际写入仍需核实目录、版本和基线。

可能返回 `RUN_NOT_FOUND` 或 `TOPIC_NOT_FOUND`。
