# research_resume_run

拉起已有 Run：一次调用、零版本号。已关闭的 Run 重新打开；已归档的 Run 由内核移回工作区并换成本日期的新编号。复用默认来自活跃池：已归档的 Run 只有在用户显式指定时才拉起（这是引导约定，不是内核限制）。

## 输入

| 字段 | 类型 | 必填 | 默认值 | 说明 |
|---|---|---|---|---|
| `runId` | `run_<uuid>` | 是 | | 目标 Run |
| `note` | string | 否 | | 追加到进展 `decisions` 的一笔记录；不覆盖既有进展 |
| `claim` | boolean | 否 | `true` | 认领负责人；已有负责人时不覆盖 |

不需要 `expectedVersion`：内核在事务内读取当前版本并做乐观锁，并发冲突返回 `RUN_VERSION_CONFLICT`，重试即可。

## 输出

- `run`：拉起后的 Run；
- `progress`：拉起后的进展报告；
- `reopened`：是否从 `completed`、`cancelled` 或 `archived` 重新打开；
- `restoredFromArchive`：是否从归档移回工作区；
- `claimed`：本次是否认领了负责人；
- `resumedFromSuspend`：本次是否解除了内核写入的挂起标记；
- `note`：写入的备注；
- `allowedActions`：拉起后允许的动作；
- `summary`：治理摘要（队列、关闭清单、`nextAction`）；
- `warnings`（可选）：治理提示；
- `workflowGuidance`：同 `research_create_run`，含 `runTypeChoice`、`patchFirst`、`lightPatch`（模板里是最新的 `expectedVersion`）与 `dailyReport`（纯建议，不构成门禁）。
- `reportingGuidance`（可选）：同 `research_create_run`。拉起已有 Run 时通常为 `existing-run` 场景：`writeCount: 1`、`reportPhases` 只有「本轮收口（只写一次）」、`appendPolicy` 给出直改与追加口径；当任务报告（`README.md`）尚未完成、或本次从归档/挂起恢复时返回，提醒按节奏落笔、维护 `## 报告索引` 与 `## 一级资产`，并同步更新结构化标注（`progress.json`）。

## 调用示例

输入（在已有 Run 上继续下一轮）：

```json
{ "runId": "run_22222222-2222-4222-8222-222222222222", "note": "第二轮：补测试并收口" }
```

输出（节选）：

```json
{
  "run": { "id": "run_22222222-2222-4222-8222-222222222222", "status": "active", "version": 3 },
  "resumedFromSuspend": false,
  "restoredFromArchive": false,
  "reportingGuidance": {
    "scenario": "existing-run",
    "writeCount": 1,
    "reportPhases": [{ "phase": "本轮收口（只写一次）", "when": "本轮修改做完并验证后写一次；不重复写开局的规划。", "mustCover": ["本轮改了什么、为什么改、验证证据。", "按 appendPolicy 决定改写既有段落还是追加本轮小节。"] }],
    "appendPolicy": ["破坏性/需全文一致 → 直接改写原段落并自查旧结论残留。", "追加性质 → 章节末尾追加带轮次的小节。", "同一轮只写一次。"],
    "readmePath": "runs/change/2026-12-10-09-night-temperature/README.md",
    "readmeStatus": "complete",
    "hint": "本轮只写一次报告：做完并验证后按「破坏性→直接改写，追加性质→章节末尾追加」落笔……"
  }
}
```

## 内部规则

- 归档可逆由内核负责到底：把归档目录移回 `runs/<runType>/`，退役 `manifest.json` 到 `manifest-history/`（保留痕迹，不再冒充归档状态），重建父级索引；
- 塞回时换成本日期的新编号（`runs/<runType>/YYYY-MM-DD-NN-slug`），避免后续改动继续落在很久以前的那条记录里；同名目录冲突时顺延编号，不阻塞拉起；
- 目录改名后重新指向已登记的绝对路径：patch、释放快照和进展里的证据/产物路径只在目标文件确实存在时改写，不伪造；
- `note` 追加到进展 `decisions`；`inProgress` 为空时用 `note` 或原 `nextSteps` 的第一项顶上；已有进展内容不覆盖；
- 进展状态在从归档恢复时重置为 `active`；活跃态拉起时保持原有 `active` 或 `blocked` 不变；
- 默认认领：Run 尚无负责人时写入调用方；已有负责人时不覆盖，并在 `claimed` 中如实返回；
- 被内核挂起的 Run（`suspendedAt` 有值）在这里解除标记：`resumedFromSuspend` 如实返回；
- 每次拉起写入内核运行日志（`run.resumed`），与新建、归档一样出现在管理台首页的内核日志里。

## 限制

- 归档目录缺失时返回 `RUN_STATUS_CONFLICT`，需要先恢复目录；
- 拉起不会自动重建独享 worktree：需要时再调用 `research_prepare_run_workspace`。挂起时已被内核释放的 worktree 不会自动重建，挂起前自动生成的 patch 仍留在 Run 里可校验和应用。

## 错误

`RUN_NOT_FOUND`、`RUN_STATUS_CONFLICT`、`RUN_VERSION_CONFLICT`、`RUN_PROGRESS_NOT_FOUND`、`RUN_PROGRESS_VERSION_CONFLICT`、`PERMISSION_DENIED`。
