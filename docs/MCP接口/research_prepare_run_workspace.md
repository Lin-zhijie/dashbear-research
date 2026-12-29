# research_prepare_run_workspace

为 Run 返回直接工作区，或基于明确基线创建、恢复、刷新独享 Git worktree。

Run 默认直接在正式工作区工作；本接口用于按需准备一个独享 worktree、重建、换基线，或显式改用 `direct`。`direct` 适合普通文件、目录、数据和正式文档整理；`isolated` 适合需要干净基线做隔离验证的正式修改。独享 worktree 的唯一目的是生成 patch：`research_create_patch` 默认在生成后立即释放它，需要下一个 patch 时重新准备干净工作区。

## 输入

| 字段 | 类型 | 必填 | 默认值 | 说明 |
|---|---|---|---|---|
| `runId` | `run_<uuid>` | 是 | | 已登记的 Run ID |
| `expectedVersion` | integer | 是 | | Run 当前版本 |
| `mode` | enum | 是 | | `direct` 或 `isolated` |
| `baseCommit` | 40 位哈希 | 否 | 当前 HEAD | 独享 worktree 基线 |
| `baselineMode` | head / working | 否 | head | working 捕获实际输入，不要求预先 commit |
| `untrackedPaths` | string[] | 否 | [] | 明确选择的未跟踪普通文件，不接受目录、秘密和运行数据 |
| `refresh` | boolean | 否 | `false` | 是否删除并重建候选 worktree |

## 输出

`workspacePath`、`baseCommit`、`candidateStatus`、Run 新版本和是否复用；`isolated` 还返回 `linkedPaths`，列出本次以联接方式接入的依赖目录。working 模式还返回 baselineId、head；baseCommit 是 B 的快照提交，不等于正式 H。

核对 [`cleanupPolicy`](research_list_runs.md#清理策略) 中当前生效的两项开关和时长。受管候选 worktree 由专用流程保全并释放，不要手工清理。其他写入根 `tmp/` 的内容必须能随时重建。

## 内部流程

- `direct`：返回课题正式工作区路径；
- `isolated`：确认课题根目录是 Git 根目录，创建 detached worktree，并把官方工作区的依赖目录以联接方式接入，使 worktree 可以直接构建和测试；
- worktree 目录固定为 `runs/<type>/<run>/tmp/candidate-worktree`；
- 联接只用于依赖，不进入 patch：创建 patch 与计算工作区树哈希时都排除这些联接；
- 独享 worktree 与正式工作区中的文件都可编辑，内核不施加任何只读限制。

若 Run 已有独享 worktree 且 `refresh=false`，直接返回现有路径。`refresh=true` 会删除该 Run 的旧 worktree。

## 错误

`WORKSPACE_NOT_GIT`、`RUN_VERSION_CONFLICT`、`RUN_WORKSPACE_CONFLICT`。

working 与显式 baseCommit 互斥；direct 模式也可捕获输入而不创建候选目录。快照保留原索引和文件字节的专用引用，不移动分支或用户暂存区。刷新是明确的重建动作，不应为了下一步调用重复刷新。
