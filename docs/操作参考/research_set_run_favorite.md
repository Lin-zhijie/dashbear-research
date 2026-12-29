# dashbear run favorite

本文保留业务字段和操作标识，使用 CLI 调用。可用 `dashbear run favorite --help` 核对选项。

设置本机收藏。收藏可用于筛选，并保护整条任务免受本机自动清理。收藏不置顶，不改变最近活动时间，不能防止根 `tmp/` 单独清理。

## 使用前提

- 调用方对 Run 所属课题有访问权限；
- 不需要版本号，收藏不影响补丁操作的乐观锁。
- 若任务已超过本机保留期，取消收藏后可能在下一次检查时被移走。详见[任务清理](../管理台.md#任务清理)。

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
2. 更新 `runs.favorite`，保留原版本、活动时间和同步来源。
3. 写入 `RUN_FAVORITE_CHANGED` 审计事件。

## 存储边界

- 收藏只保存在本机内核 SQLite；`run.json` 与 README 都不会写入该字段，跨端同步也不会覆盖或清除本机收藏。
- `research_list_runs` 支持 `favorite` 过滤（`true` 只看收藏、`false` 只看未收藏），`research_get_run` 与列表项的 `run` 都带 `favorite` 字段。

## 错误

`RUN_NOT_FOUND`、`TOPIC_NOT_FOUND`、`PERMISSION_DENIED`、`VALIDATION_ERROR`。
