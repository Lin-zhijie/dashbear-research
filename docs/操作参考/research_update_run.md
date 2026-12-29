# dashbear run update

本文保留业务字段和操作标识，使用 CLI 调用。可用 `dashbear run update --help` 核对选项。

按 Run 版本更新名称、目标、标签、分类、类型或负责人，也可以追加验收条件和来源。

## 输入

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `runId` | `run_<uuid>` | 是 | |
| `expectedVersion` | integer | 是 | |
| `patch.appendAcceptance` | object | 否 | 一次追加一条，内含 `criterion` 和 `source` |
| `patch.title` | string | 否 | |
| `patch.goal` | string | 否 | |
| `patch.categories` | string[] | 否 | |
| `patch.tags` | string[] | 否 | |
| `patch.runType` | enum | 否 | `explore`、`change`、`daily` |
| `patch.assigneeId` | string/null | 否 | 当前执行方 |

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

版本冲突先重读 `summary.acceptanceHistory.additions`。同条件同来源已存在时无需重发，重发会返回校验错误。引用早期计划不能将补记倒签为预注册。

## 类型晋升

```text
daily → explore
daily → change
explore → change
```

这些方向只作建议。调整类型保留原 ID 和目录，不会改变最近活动时间。

## 输出

只返回精简回执，不返回完整 Run：

- `traceId`：本次调用轨迹 ID；
- `receipt.runId`、`receipt.version`、`receipt.updatedAt`、`receipt.lastActivityAt`；
- `receipt.warnings`、`receipt.readmePending`：如有缺失事实时返回。

需要完整 Run、patch、治理摘要、体检清单和允许动作时调用 `research_get_run`；需要进展全文时调用 `research_get_run_progress`。回执不代替读取。

## 内部流程

1. 校验调用方与乐观锁版本。
2. 在同一数据库事务中更新 Run 元数据，按需追加验收登记。
3. 更新 `run.json`、索引和审计事件。
