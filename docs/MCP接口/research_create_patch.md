# research_create_patch

从独享 worktree 或正式脏工作区提取最终净变化，生成可应用 patch。独享 worktree 中以联接方式接入的依赖目录自动排除，不进入 patch。

## 输入

| 字段 | 类型 | 必填 | 默认值 | 说明 |
|---|---|---|---|---|
| `runId` | `run_<uuid>` | 是 | | 已登记的 Run ID |
| `expectedVersion` | integer | 是 | | Run 版本 |
| `title` | string | 是 | | patch 标题 |
| `slug` | string | 否 | 标题 | patch 文件名 |
| `source` | enum | 是 | | `candidate` 或 `official-dirty` |
| `baseCommit` | 40 位哈希 | 否 | 工作区基线 | 显式比较基线 |
| `includePaths` | string[] | 否 | `[]` | 相对路径范围；空表示整个工作区 |
| `excludePaths` | string[] | 否 | `[]` | 额外排除范围 |
| `validateAfterCreate` | boolean | 否 | `true` | 创建后立即验证 |
| `releaseWorkspaceAfterCreate` | boolean | 否 | `true` | `source=candidate` 时生成 patch 后立即释放候选 worktree（先保存保全快照） |

## 输出

`patch`，以及默认返回的 `validation`。`source=candidate` 时还返回：

- `workspaceReleased`：是否已释放候选 worktree；
- `warnings`：释放过程中的异常说明，例如候选 worktree 释放失败；patch 已生成成功时不回退 patch。

## 多个 patch

一个 Run 可以有多个 patch，允许基于同一基线并行生成。鼓励把语义不同的修改拆开，用命名区分「语义不同」与「同一语义的不同轮次」（例如 `<语义>-r<轮次>`）；这只是引导层建议，内核不校验命名。

`source=candidate` 时 worktree 生成 patch 后即被释放：需要下一个 patch 时重新调用 `research_prepare_run_workspace` 准备干净工作区，不存在基线漂移。

## 生成方式

内核使用临时 `GIT_INDEX_FILE`：

1. `git read-tree <baseCommit>`；
2. 将候选最终文件树加入临时 index；
3. 提取 `git diff --cached --binary --full-index`；
4. 删除临时 index。

因此不会修改用户真实暂存区，并支持新文件、删除、重命名和二进制内容。

`runs/**` 和 `.dashbear/topic-auth.json` 默认不进入 patch。

## 存储

```text
<run>/patches/0001-slug.patch
<run>/patches/0001-slug.json
```

## 错误

`RUN_WORKSPACE_CONFLICT`、`PATCH_VALIDATION_FAILED`、`WORKSPACE_OPERATION_FAILED`、`PERMISSION_DENIED`。
