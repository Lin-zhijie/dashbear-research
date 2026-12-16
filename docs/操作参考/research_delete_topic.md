# dashbear topic unregister

本文保留业务字段和操作标识，使用 CLI 调用。可用 `dashbear topic unregister --help` 核对选项。

删除课题的内核登记，以及该课题在数据库中的 Run 和 patch 元数据。课题工作区中的文件不会被删除（`.dashbear/topic-auth.json` 被置为 revoked）。

## 使用前提

- 调用方对课题有访问权限；
- 已通过 `research_get_topic` 或 `research_list_topics` 读取当前 `version`；
- 调用方明确知道该操作会移除课题、Run 和 patch 的内核记录。

## 输入

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `topicId` | `top_<uuid>` | 是 | 要删除的课题 ID |
| `expectedVersion` | integer | 是 | 当前课题版本 |
| `confirmTopicId` | string | 是 | 必须与 `topicId` 完全一致 |
| `reason` | string | 是 | 删除原因，3 至 500 字符 |

## 输出

| 字段 | 说明 |
|---|---|
| `topicId` | 已删除的课题 ID |
| `workspaceRoot` | 保留的工作区路径 |
| `deletedAt` | 删除时间 |
| `workspaceFilesPreserved` | 固定为 `true` |

## 内部流程

1. 校验调用方、课题是否存在和乐观锁版本。
2. 校验 `confirmTopicId`。
3. 写入 `TOPIC_DELETED` 审计事件。
4. 删除该课题的 patch 元数据。
5. 删除该课题的 Run 元数据。
6. 清理幂等记录并保留工作区文件。
7. 删除课题登记。

该操作不删除工作区、Run 目录、文档、证据或 patch 文件。

## 错误

`TOPIC_NOT_FOUND`、`TOPIC_VERSION_CONFLICT`、`VALIDATION_ERROR`、`PERMISSION_DENIED`。
