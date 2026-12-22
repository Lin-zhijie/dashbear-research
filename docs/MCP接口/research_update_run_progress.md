# research_update_run_progress

更新 Run 的实时进展报告。该接口用于让 Agent 和用户可以持续看到任务做了什么、正在做什么、还差什么以及有哪些风险。

验收条件属于 Run 元数据，替换或追加进展都不改变验收记录。补记请用 [dashbear run update](../操作参考/research_update_run.md) 和 Run 版本，勿传进展版本。

## 输入

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `runId` | string | 是 | 要更新的 Run。 |
| `expectedVersion` | integer | 否 | 当前报告版本，用于乐观锁；`mode="replace"` 时必填，`mode="append"` 可省略。 |
| `mode` | enum | 否 | `replace`（默认，覆盖整份报告）或 `append`（摘要取本次值，列表去重追加，可省略 `expectedVersion`）。 |
| `claims` | string[] | 否 | 声明本次在该 Run 上做哪一块；传空数组表示释放自己的全部 claims。 |
| `verification` | object | 否 | `{ command, note? }`：声明当前工作区内容已用这条命令验证过；内核记录树哈希、命令与时间戳，作为验证证据留存。 |
| `summary` | string | 是 | 当前进展摘要。 |
| `completed` | string[] | 否 | 已完成事项。 |
| `inProgress` | string[] | 否 | 正在处理的事项。 |
| `nextSteps` | string[] | 否 | 下一步。 |
| `decisions` | string[] | 否 | 关键决策。 |
| `evidence` | object[] | 否 | `{ path, note? }` 证据引用。 |
| `artifacts` | object[] | 否 | `{ path, note? }` 产物引用。 |

## 给下一位接手者留下持久引用

继续使用 `{path, note?}`。例如将以下字段放入更新请求，分别保留过程证据、文献条目标识、显式本地副本和外部来源。

```json
{
  "evidence": [
    {"path":"evidence/measurements.csv","note":"测量原表"},
    {"path":"literature:K1","note":"文献库稳定键"},
    {"path":"literature/papers/group/K1/paper.pdf","note":"本机副本"},
    {"path":"doi:10.1234/example"},
    {"path":"https://example.org/method"}
  ],
  "artifacts": [{"path":"artifacts/report.md"}]
}
```

Run 内优先使用标准目录下的相对路径。文献条目用 `literature:KEY`，另列课题相对文件时支持 `literature/papers/[分组/]KEY/` 下的 `paper.pdf`、`record.json`、`report-ai.md` 和 `report-human.md`。分组变动可能导致显式副本路径失效，保留稳定键供文献台另查。DOI 可用裸值或 `doi:` 前缀。内核不调用插件查找副本，也不下载文件。

## 状态与队列

- `active`（默认）：正常状态（无论刚启动、推进中还是阶段动作已做完等待自动归档，都保持 `active`），没有未应用 patch 时位于 `active`（活跃中）队列，满自动归档阈值后由内核自动归档；队列里没有“可归档”；
- 进展没有状态字段也没有阻塞列表：只有摘要、已完成、进行中、下一步、关键决策、证据与产物这些描述性事实。卡点写进 `summary` 或 `nextSteps`，需要用户回答的问题直接在对话里问——不落在 Run 上，因此不存在需要事后取消的标记。历史上的 `status` / `blockers` 入参会被忽略，不会被写进进展。

## 输出

成功时返回 `traceId` 与 `receipt`，不回传完整进展。旧调用方仍可读取 `receipt.runId`、`progressId`、`version`、`updatedAt`。分项以同次调用的回执为准。

| 分项 | 可核对的事实 |
|---|---|
| `receipt.progress` | `recorded` 及上述四个标识和版本字段。数据库写入失败或版本冲突仍走工具错误。 |
| `receipt.mirror` | `recorded` 表示已写入 `progress.json`。`failed` 附 `reason=mirror-write-failed`，不撤销进展。 |
| `receipt.verification` | `recorded` 附 `id`、`treeHash`、`recordedAt`。`skipped` 附 `not-requested` 或 `no-workspace`。`failed` 附 `verification-record-failed`。后两类均通过 `reason` 说明原因。 |

本次写入后的进展若引用可读的 Run 根 `tmp/` 文件，顶层 `temporaryReferences.items` 列出 `field`、从 0 开始的 `index`、原 `path` 和 Run 内 `relativePath`。若实际要清理的直接子项拼写不同，另给 `cleanupPath`，例如 `tmp/DIR/leaf` 对应 `tmp/dir`。它供核对删除记录，不能当作现址。`hint` 提醒归档前将必要材料另存到 `evidence/` 并更新引用，或保留稳定来源。缺失文件和 `evidence/tmp/` 不算即将失效的缓存。提示不影响写入或归档，内核不会自动搬存。复核现址用[读取进展](research_get_run_progress.md)。

有报告缺口时顶层返回 `reportingGuidance`，含 `hint`、可用的 `facts` 和 `nextRead`。读取完整报告用 `research_get_run_progress`。无 MCP 的执行者向协调者交接命令、结果、工作区和证据，协调者核对同一工作树后代登，保留实际执行者及局限。切勿因镜像或验证失败盲目重放整次进展。

## 行为

- 仅未归档（`active`）Run 可以更新进展；
- `mode="append"` 在同一事务内读取最新版本并去重追加列表项，更新当前摘要；
- `claims` 的声明与释放都记录调用方与时间，`research_get_run_progress` 会返回当前 claims；
- `verification` 只登记证据（树哈希、命令与时间戳），不代替实际验证。
- 每次成功更新递增版本并记录审计；
- 版本冲突返回 `RUN_PROGRESS_VERSION_CONFLICT`；
- Run 归档后，进展报告随之冻结（不可再写），拉起后恢复可写；
- 进展提交后尝试原子写入 `<runDir>/progress.json` 镜像（供跨端同步还原），同时将本机 `syncOrigin` 置为 `local`；
- 更新进展不会改变 Run 归档状态、README、证据文件或 patch。
