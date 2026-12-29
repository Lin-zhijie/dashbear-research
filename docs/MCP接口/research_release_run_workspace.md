# research_release_run_workspace

先保存独享 worktree 的完整净变化，再移除 Git worktree 并解除候选工作区登记。保留 Run 和进展。生成补丁时已释放的工作区无需重复释放。

## 输入

| 字段 | 类型 | 说明 |
|---|---|---|
| `runId` | `run_<uuid>` | 目标 Run |
| `expectedVersion` | integer | Run 当前版本 |
| `reason` | string | 释放原因，可留空 |

## 行为

1. 以 Run 基线创建临时索引；
2. 捕获候选工作区全部 tracked、staged、unstaged 和 untracked 净变化；
3. 在 Run 的 `releases/` 中保存完整 patch 和 manifest；
4. 把 `releases/` 幂等登记到 Run README 的一级资产，并刷新 `tmp/` 索引；
5. 移除 Git worktree 并确认登记消失；
6. 把 Run 更新为 `candidateStatus=none`；
7. 写入审计和释放记录。

释放快照用于防止未登记修改丢失，**不等于已应用正式 patch**。

快照覆盖 tracked、staged、unstaged 和 untracked 净变化，包括未被任何登记 patch 的 `affectedPaths` 覆盖的路径。候选目录已经缺失时只释放登记状态并记录 `snapshotTree=missing`。

## 权限

任何调用方都可以释放，不要求特定身份。释放是内核对自己创建的独享 worktree 的闭环责任。
