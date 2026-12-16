# dashbear run favorite

本文保留业务字段和操作标识，使用 CLI 调用。可用 `dashbear run favorite --help` 核对选项。

给 Run 打上或取消收藏标记。**收藏只是一个独立的查看标记**：不改变状态、队列、挂起标记、最后活动时间与版本号，也不写入工作区文件；被收藏的 Run 仍然照常出现在它原本的队列里，只是方便集中查看。

## 使用前提

- 调用方对 Run 所属课题有访问权限；
- 不需要版本号：收藏与乐观锁无关，不会给进行中的 patch / 归档操作制造冲突；
- 归档后的 Run 同样可以收藏。

## 输入

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `runId` | `run_<uuid>` | 是 | 目标 Run ID |
| `favorite` | boolean | 是 | `true` 收藏，`false` 取消收藏 |

## 输出

| 字段 | 说明 |
|---|---|
| `runId` | Run ID |
| `favorite` | 变更后的收藏状态 |
| `version` | Run 版本号；收藏不改变版本，返回的仍是同一个版本 |
| `changedAt` | 本次变更时间 |

## 内部流程

1. 校验调用方与课题是否存在。
2. 只翻转 `runs.favorite` 一列：不写 `version`、`last_activity_at`、`suspended_at`、`sync_origin`，因此不会解除挂起、不会重置自动归档计时、也不会改变任何队列归属。
3. 写入 `RUN_FAVORITE_CHANGED` 审计事件。

## 存储边界

- 收藏只保存在本机内核 SQLite；`run.json`、归档 `manifest.json` 与 README 都不会写入该字段，跨端同步也不会覆盖或清除本机收藏。
- `research_list_runs` 支持 `favorite` 过滤（`true` 只看收藏、`false` 只看未收藏），`research_get_run` 与列表项的 `run` 都带 `favorite` 字段。

## 错误

`RUN_NOT_FOUND`、`TOPIC_NOT_FOUND`、`PERMISSION_DENIED`、`VALIDATION_ERROR`。
