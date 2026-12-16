# research_update_run_progress

更新 Run 的实时进展报告。该接口用于让 Agent 和用户可以持续看到任务做了什么、正在做什么、还差什么以及有哪些风险。

## 输入

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `runId` | string | 是 | 要更新的 Run。 |
| `expectedVersion` | integer | 否 | 当前报告版本，用于乐观锁；`mode="replace"` 时必填，`mode="append"` 可省略。 |
| `mode` | enum | 否 | `replace`（默认，覆盖整份报告）或 `append`（只追加列表项，可省略 `expectedVersion`，多 Agent 协作时不会互相覆盖）。 |
| `claims` | string[] | 否 | 声明本次在该 Run 上做哪一块；传空数组表示释放自己的全部 claims。 |
| `verification` | object | 否 | `{ command, note? }`：声明当前工作区内容已用这条命令验证过；内核记录树哈希、命令与时间戳，作为验证证据留存。 |
| `summary` | string | 是 | 当前进展摘要。 |
| `completed` | string[] | 否 | 已完成事项。 |
| `inProgress` | string[] | 否 | 正在处理的事项。 |
| `nextSteps` | string[] | 否 | 下一步。 |
| `decisions` | string[] | 否 | 关键决策。 |
| `evidence` | object[] | 否 | `{ path, note? }` 证据引用。 |
| `artifacts` | object[] | 否 | `{ path, note? }` 产物引用。 |

## 状态与队列

- `active`（默认）：正常状态（无论刚启动、推进中还是阶段动作已做完等待自动归档，都保持 `active`），没有未应用 patch 时位于 `active`（活跃中）队列，满自动归档阈值后由内核自动归档；队列里没有“可归档”；
- 进展没有状态字段也没有阻塞列表：只有摘要、已完成、进行中、下一步、关键决策、证据与产物这些描述性事实。卡点写进 `summary` 或 `nextSteps`，需要用户回答的问题直接在对话里问——不落在 Run 上，因此不存在需要事后取消的标记。历史上的 `status` / `blockers` 入参会被忽略，不会被写进进展。

## 输出

只返回精简回执，不返回完整报告：

- `traceId`：本次调用轨迹 ID；
- `receipt.runId`、`receipt.progressId`、`receipt.version`、`receipt.status`、`receipt.updatedAt`。

需要完整报告时调用 `research_get_run_progress`。回执不代替读取。

## 行为

- 仅未归档（`active`）Run 可以更新进展；
- `mode="append"` 在同一事务内读取最新版本并去重追加列表项，不覆盖其它 Agent 写入的内容；
- `claims` 的声明与释放都记录调用方与时间，`research_get_run_progress` 会返回当前 claims；
- `verification` 只登记证据（树哈希、命令与时间戳），不代替实际验证。
- 每次成功更新递增版本并记录审计；
- 版本冲突返回 `RUN_PROGRESS_VERSION_CONFLICT`；
- Run 归档后，进展报告随之冻结（不可再写），拉起后恢复可写；
- 每次成功更新同步原子写入 `<runDir>/progress.json` 镜像（供跨端同步还原），同时将本机 `syncOrigin` 置为 `local`；
- 更新进展不会改变 Run 归档状态、README、证据文件或 patch。
