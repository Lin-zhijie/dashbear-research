# research_apply_patch

将已验证 patch 应用到课题正式工作区。工具不自动 commit 或 merge。

## 输入

| 字段 | 类型 | 必填 |
|---|---|---|
| `runId` | `run_<uuid>` | 是 |
| `patchId` | `pat_<uuid>` | 是 |

## 输出

- `patch`：更新后的 patch 记录（`status` 变为 `applied`，含 `appliedAt`）；
- `applyGuidance`（第四层即时引导，纯建议，不构成门禁）：
  - 成功时 `state: "applied"`：`hint` 说明「已应用 ≠ 已提交」，`facts` 给出「同一路径上更晚落地的 patch 会让本 patch 无法再回退（回退按相反顺序）」等约束，`recoverySteps` 为空；
  - 仅在 `PATCH_APPLY_FAILED` 时 `state: "failed"`，随 `PATCH_APPLY_FAILED` 的错误详情（`structuredContent.error.details.applyGuidance` 与兼容文本）一起返回：`hint` 说明失败多半来自另一个 Run 或用户并发改动、或 patch 基线过期，`recoverySteps` 给出可直接照做的重来步骤，并提醒同一原因连续两次时先核对基线。

## 前置条件

- patch 属于该 Run；
- 状态为 `validated`、`created` 或可重新应用的 `reversed`；
- 受影响文件必须等于 patch 记录的完整前像；HEAD 可以不同，无关提交不自动阻塞；
- 前像不再逐字匹配时允许两层放宽：`git apply` 自带的上下文匹配加行号偏移，以及只接受干净结果的三方合并（base 取 patch 基线、ours 取当前文件、theirs 取 patch 结果）；禁止 fuzz，禁止把冲突标记写进正式工作区；
- 反向撤销不放宽：前像不匹配即拒绝；
- `git apply --check` 必须通过。

## 内部流程

1. 校验 active Run、patch 状态、哈希、当前路径策略及 B/F 内容契约。
2. 必要时先验证。
3. 应用 patch。
4. 将 patch 状态更新为 `applied`。
5. 先记录 writing 意图再写文件，核对后像后登记；数据库更新失败保留意图，下一次可凭完整后像恢复，不对未知文件盲目补偿回滚。

## 调用示例

成功（节选）：

```json
{
  "patch": { "id": "pat_d4a9d4a9-…", "status": "applied", "affectedPaths": ["src/…", "tests/…"] },
  "applyGuidance": {
    "state": "applied",
    "hint": "patch 已应用到正式工作区，但没有提交：它只落在工作区。先跑构建与相关测试，再把结论写进进展与任务报告；要进入正式历史仍需显式提交。",
    "facts": ["applied ≠ committed：提交是另一件事，归档也不会替你提交。", "同一路径上更晚落地的 patch 会让本 patch 无法再回退，回退必须按相反顺序。"],
    "recoverySteps": []
  },
  "traceId": "…"
}
```

失败：错误详情里带同一套引导，便于直接照着重来，而不是重复应用同一条 patch。

```text
PATCH_APPLY_FAILED: 前像不匹配 details={"conflicts":["src/application/run-service.ts"],"conflictDetails":{…},"applyGuidance":{"state":"failed","hint":"应用失败先别慌，也别重复盲试：很可能是另一个 Run 或用户同时在改同一批文件，或者 patch 基线已经过期。…","facts":[…],"recoverySteps":["读失败详情里的 conflicts / conflictDetails / unmergeable 与 git status --short，分清是“官方工作区已有别人的改动”还是“patch 基线过期”。","若是顺序问题：先用 research_reverse_patch 按相反顺序回退本 Run 更晚落地的 patch，再重试应用。","若是内容问题：用 research_prepare_run_workspace(mode=\"isolated\", baselineMode=\"working\") 取工作区现状，调整后重新 research_create_patch → research_validate_patch → research_apply_patch。"]}} (traceId=…)
```

## 限制

工具只修改工作区，不执行 Git commit、merge、push 或远端操作。重复调用同一已应用 patch 是幂等的。

## 错误

`PATCH_APPLY_FAILED`、`PATCH_STATUS_CONFLICT`、`RUN_STATUS_CONFLICT`。

`PATCH_APPLY_FAILED` 的详情包含 `conflicts`（前像不匹配的路径）、`baseCommit`，以及存在三方合并冲突时的结构化 `conflictDetails`；冲突由 AI 在本轮解决，内核不会把带冲突标记的结果写进主干。

重复调用先核对登记后像；内容已漂移时返回冲突。内核写入与数据库不构成原子事务。中断后请核对实际文件和补丁记录，再决定是否重试。
