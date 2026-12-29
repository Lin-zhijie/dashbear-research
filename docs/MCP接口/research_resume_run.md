# research_resume_run

按 ID 在原目录接续 Run，不要求传入版本号。任务可以跨会话反复接续。若仅需查看，直接用 [research_get_run](research_get_run.md)。

## 输入

| 字段 | 类型 | 必填 | 默认值 | 说明 |
|---|---|---|---|---|
| `runId` | `run_<uuid>` | 是 | | 目标 Run |
| `note` | string | 否 | | 追加到进展 `decisions` 的一笔记录；不覆盖既有进展 |
| `claim` | boolean | 否 | `true` | 认领负责人；已有负责人时不覆盖 |

遇到版本冲突先核对最新记录。`note` 会写入决策，收到不确定的回执时不要盲目重发。

## 输出

- `run`：接续后的 Run；
- `progress`：接续后的进展报告；
- [`cleanupPolicy`](research_list_runs.md#清理策略) 给出本机有效开关和时限。先核实原证据与成果位置。Run 根 `tmp/` 不能保存唯一副本。
- `claimed`：本次是否认领了负责人；
- `note`：写入的备注；
- `allowedActions` 给出可用操作。
- `summary` 提供检查项和 `nextAction` 等建议。
- `warnings`（可选）：治理提示；
- `workflowGuidance`：同 `research_create_run`，含 `runTypeChoice`、`patchFirst`、`lightPatch`（模板里是最新的 `expectedVersion`）与 `dailyReport`（纯建议，不构成门禁）。
- `reportingGuidance` 按需给出写作建议与 `nextRead`，详见 [创建 Run](research_create_run.md)。路径重叠见 `summary.signals.overlappingPaths` 和 `warnings`。

## 调用示例

输入（在已有 Run 上继续下一轮）：

```json
{ "runId": "run_22222222-2222-4222-8222-222222222222", "note": "第二轮：补测试并收口" }
```

输出（节选）：

```json
{
  "run": { "id": "run_22222222-2222-4222-8222-222222222222", "version": 3 },
  "claimed": false,
  "cleanupPolicy": { "tmpCleanupEnabled": true, "tmpIdleHours": 24, "cleanupEnabled": false, "retentionDays": 30 },
  "reportingGuidance": {
    "scenario": "existing-run",
    "writeCount": 1,
    "reportPhases": [{ "phase": "本轮收口（只写一次）", "when": "验证后" }],
    "readmePath": "runs/change/2026-12-10-09-night-temperature/README.md",
    "readmeStatus": "complete",
    "hint": "本轮只写一次，核对结论、证据与链接。"
  }
}
```

## 接续规则

- 沿用原 ID、目录、编号和进展。既有位置不改变写入范围。目录异常时先[检查任务目录](../操作参考/research_reconcile_runs.md)。
- 默认仅在无人负责时认领。只认领不改变最近活动时间。传 `claim=false` 且不写 `note` 时不会追加进展。
- `note` 会作为一条带时间的决策追加，更新进展与最近活动时间。没有新增判断时省略，不用它保活。
- 需要独享 worktree 时另用 [research_prepare_run_workspace](research_prepare_run_workspace.md)。

## 错误

`RUN_NOT_FOUND`、`RUN_STATUS_CONFLICT`、`RUN_VERSION_CONFLICT`、`RUN_PROGRESS_NOT_FOUND`、`RUN_PROGRESS_VERSION_CONFLICT`、`PERMISSION_DENIED`。
