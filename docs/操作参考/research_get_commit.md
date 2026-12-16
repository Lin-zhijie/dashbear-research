# dashbear git show

本文保留业务字段和操作标识，使用 CLI 调用。可用 `dashbear git show --help` 核对选项。

## 用途

读取课题工作区中单个提交的完整信息：元数据、变更文件与补丁片段。适合管理台展示提交详情、核对变更范围。

内核不执行提交，因此这里没有内核提交收据；提交完全来自仓库自身历史。

本接口只读，不改变工作区、分支或暂存区。

## 输入

| 字段 | 必填 | 结构 |
|---|---|---|
| `topicId` | 是 | 课题 ID |
| `commit` | 是 | 4–40 位十六进制提交哈希或前缀 |

## 输出

- `topic`：课题 ID、标题和工作区根目录；
- 提交元数据：`commit`、`shortCommit`、`subject`、`body`、`authorName`、`authorEmail`、`authorDate`、`committerName`、`committedAt`、`parents`；
- `files`：每个变更文件的 `path`、`status`、`insertions`、`deletions` 和 `binary`；
- `patch`：统一 diff 文本，超过 200000 字符时截断并置 `patchTruncated=true`。

## 内部流程

1. 检查课题是否存在，并校验提交哈希格式；
2. 用 `git rev-parse --verify` 解析完整提交哈希，解析失败返回 `VALIDATION_ERROR`；
3. 读取提交元数据、`diff-tree` 文件统计与名称状态，以及带上下文的补丁文本。

## 边界

- 课题工作区不是 Git 仓库根目录时返回 `WORKSPACE_NOT_GIT`；
- 不存在的提交返回 `VALIDATION_ERROR`，不会返回其他课题的提交；
- 补丁只用于展示，不作为可应用 patch；正式交付仍使用 `research_create_patch` 与 `research_apply_patch`。
