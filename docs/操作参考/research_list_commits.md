# dashbear git log

本文保留业务字段和操作标识，使用 CLI 调用。可用 `dashbear git log --help` 核对选项。

## 用途

读取课题工作区的 Git 提交历史。适合管理台展示不同课题的 commit 历史，以及按说明、作者或哈希前缀查找提交。

内核不执行提交，也不记录提交收据或提交策略：历史完全来自仓库自身的 `git log`，本接口只是只读展示。

本接口只读：不创建提交、不移动分支、不修改暂存区。

## 输入

| 字段 | 必填 | 结构 |
|---|---|---|
| `topicId` | 否 | 课题 ID；省略时读取已登记课题（最多 200 个） |
| `limit` | 否 | 1–200，默认 50；每个课题最多读取该数量提交，合并后按时间截断 |
| `search` | 否 | 1–200 字符；匹配提交说明与作者，或按哈希前缀解析 |

## 输出

- `topics`：每个课题的 `topicId`、`title`、`status`、`workspaceRoot`、`branch`、`head`、`uncommittedCount`、`commitCount`；`commitCount` 是同一组查询不带 `limit` 时会返回的提交数，不受 `limit` 截断影响；读取失败时带 `error`；
- `items`：按提交时间倒序的提交摘要，含 `commit`、`shortCommit`、`topicId`、`topicTitle`、`subject`、`body`、`authorName`、`authorEmail`、`authorDate`、`committerName`、`committedAt`、`parents`、`filesChanged`、`insertions`、`deletions`；
- `hasMore`：合并结果是否因 `limit` 被截断；每个课题比 `limit` 多取一条用于判断。

## 内部流程

1. 校验参数；指定 `topicId` 时校验课题是否存在；
2. 读取每个课题的仓库根、分支、HEAD 和未提交改动计数（不计 `runs/`、`.dashbear/`、`node_modules/`、`dist/`、`tmp/`）；
3. 读取提交日志与 numstat 统计；带 `search` 时分别按说明、作者或哈希前缀查询并按提交去重；每个查询比 `limit` 多取一条用于判断截断；
4. 用同一组查询条件、不带上限地统计提交哈希去重后的数量，作为该课题的 `commitCount`；
5. 跨课题按提交时间倒序合并，同秒提交保留 Git 自身顺序。

## 边界

- 课题工作区不是 Git 仓库根目录时，该课题返回 `error`，其他课题仍正常返回；
- 合并提交默认不输出差异统计，`filesChanged` 可能为 0；
- 只读取当前 HEAD 可达的提交，不遍历其他分支；
- 指定的课题不存在时返回 `TOPIC_NOT_FOUND`。
