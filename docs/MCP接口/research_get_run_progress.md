# research_get_run_progress

读取一个 Run 的当前进展报告。每个 Run 创建时自动生成初始报告；未归档（`active`）Run 的进展由 Agent 持续更新，归档后冻结为最终报告。

## 输入

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `runId` | string | 是 | 要读取进展报告的 Run。 |

## 输出

返回 `progress`：

- `runId`、`topicId`；
- `claims`：当前在该 Run 上声明了负责范围的调用方列表（`id`、`callerId`、`callerKind`、`scope`、`claimedAt`）；
- `summary`：当前进展摘要；
- `completed`：已完成事项；
- `inProgress`：正在处理的事项；
- `nextSteps`：下一步；
- `decisions`：关键决策；
- `evidence`：证据路径和说明；
- `artifacts`：候选或已生成产物；
- `version`、更新者和更新时间。

## 行为

- 返回指定 Run 的报告；
- 报告是当前快照，不替代 Run README、证据文件或最终产物；
- Run 被归档后进展报告冻结并仍可读取。
