# research_reverse_patch

将已经应用的 patch 从正式工作区反向撤销。

## 输入

| 字段 | 类型 | 必填 |
|---|---|---|
| `runId` | `run_<uuid>` | 是 |
| `patchId` | `pat_<uuid>` | 是 |

## 内部流程

1. 要求 patch 当前状态为 `applied`。
2. 校验回退顺序：若仍有更晚落地（`appliedAt` 更晚）且 `affectedPaths` 与本 patch 重叠的 patch，先回退它们。
3. 执行反向 `git apply --check`。
4. 反向应用 patch。
5. 将 patch 状态更新为 `reversed`。

反向后的 patch 可以在同一基线上再次正向应用。已回退（`reversed`）的 patch 计入未落地：它的改动还没有真正进入正式工作区。

## 回退顺序

回退必须按相反顺序。路径不相交的 patch 可以各自独立回退，不受顺序约束。

## 错误

`PATCH_STATUS_CONFLICT`、`PATCH_APPLY_FAILED`、`PATCH_NOT_FOUND`、`PATCH_REVERSE_ORDER`（仍有更晚落地且受影响路径重叠的 patch，必须先回退它们；`details.laterPatchIds` 给出这些 patch 的 ID）。
