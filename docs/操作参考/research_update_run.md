# dashbear run update

本文保留业务字段和操作标识，使用 CLI 调用。可用 `dashbear run update --help` 核对选项。

更新 Run 元数据、处置、晋升类型或将已归档 Run 拉回 `active`。

## 输入

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `runId` | `run_<uuid>` | 是 | |
| `expectedVersion` | integer | 是 | |
| `patch.appendAcceptance` | object | 否 | 仅活跃 Run，一次追加一条，内含 `criterion` 和 `source` |
| `patch.title` | string | 否 | |
| `patch.goal` | string | 否 | |
| `patch.categories` | string[] | 否 | |
| `patch.tags` | string[] | 否 | |
| `patch.runType` | enum | 否 | `explore`、`change`、`daily` |
| `patch.status` | enum | 否 | 仅支持 `active`（用于将已归档 Run 拉回活跃池；一般推荐使用 `research_resume_run`） |
| `patch.disposition` | enum | 否 | `undecided`、`adopted`、`lessons`、`daily` |
| `patch.nextCheckAt` | string/null | 否 | 下一次检查时间 |
| `patch.keepOpen` | boolean | 否 | 单独开启或取消常驻，省略时保留原设置。已归档任务需先恢复或同时指定 `status: "active"`。 |
| `patch.assigneeId` | string/null | 否 | 当前执行方 |

## 让任务常驻

读取当前版本后，用 `dashbear run update --run-id <Run ID> --expected-version <版本> --patch '{"keepOpen":true}'` 开启常驻。任务会解除已有挂起，跳过后续自动挂起和自动归档。设置随 `run.json` 保存，旧记录默认关闭。取消时传 `false`，从本次更新重新计时。手动归档会清除常驻。

## 保留原条件并补记一条

先用 [research_get_run](../MCP接口/research_get_run.md) 读取 `run.id` 和 `run.version`。将以下示例中的标识和版本换成读取值，保存为 `update.json`，运行 `dashbear run update --input update.json --json`。

```json
{
  "runId": "run_00000000-0000-4000-8000-000000000000",
  "expectedVersion": 2,
  "patch": {
    "appendAcceptance": {
      "criterion": "排除重复行后再核对样本量",
      "source": "docs/计划.md#清洗"
    }
  }
}
```

条件限 1–1000 字符，来源限 1–2048 字符，首尾空白会去除。来源可写文件路径、文档章节、链接或 `message:142` 等标识。内核不代读来源。补记对象只接收这两个字段，不能指定登记时间或身份。Run 版本与审计在同一事务更新，`acceptance`、创建审计和原契约保持原样。

版本冲突先重读 `summary.acceptanceHistory.additions`。同条件同来源已存在时无需重发，重发会返回校验错误。已归档记录冻结，即便同次指定 `status=active` 也不拉起。引用早期计划不能将补记倒签为预注册。

## 类型晋升

```text
daily → explore
daily → change
explore → change
```

这些方向是**建议**，内核不禁止降级。晋升会移动 Run 到新的类型目录。

## 状态

Run 只有两个状态：`active`（已打开）与 `archived`（已归档）；不再保留 `completed` / `cancelled` 中间关闭状态。

- 归档不能通过本接口完成，必须调用 `dashbear run archive`；
- 将已归档 Run 拉回活跃池时可传 `status: "active"`（或直接调用零版本号的 `research_resume_run`），内核把目录移回工作区、退役 manifest、换成本日新编号、恢复进展为 `active` 并重置处置为 `undecided`。

## 处置

- `undecided`：尚未决定长期去向；
- `adopted`：成果正式采纳；
- `lessons`：失败、未采纳或负向参考；
- `daily`：没有形成正式成果的日常动作。

处置已决定时归档类别与处置的关系是**建议**，未决定时由归档类别确定处置。

## 输出

只返回精简回执，不返回完整 Run：

- `traceId`：本次调用轨迹 ID；
- `receipt.runId`、`receipt.version`、`receipt.status`、`receipt.keepOpen`、`receipt.disposition`、`receipt.updatedAt`、`receipt.lastActivityAt`；
- `receipt.warnings`、`receipt.readmePending`：如有缺失事实时返回。

需要完整 Run、patch、治理摘要、体检清单和允许动作时调用 `research_get_run`；需要进展全文时调用 `research_get_run_progress`。回执不代替读取。

## 内部流程

1. 校验调用方与乐观锁版本。
2. 必要时移动 Run 目录（类型调整或归档回退）。
3. 在同一数据库事务中更新 Run（归档回退时同步恢复进展状态）。
4. 更新 `run.json`、索引和审计事件。
