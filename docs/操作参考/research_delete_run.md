# dashbear run unregister

本文保留业务字段和操作标识，使用 CLI 调用。可用 `dashbear run unregister --help` 核对选项。

删除单个 Run 的内核登记及其 patch 元数据。Run 目录、文档、证据和工作区文件保持不变。

## 使用前提

- 调用方对 Run 所属课题有访问权限；
- 已通过 `research_get_run` 或 `research_list_runs` 读取当前 `version`；
- 调用方明确知道删除后该 Run 不再出现在内核查询和任务列表中。
- 若仍有独享 worktree，先核实净变化并用 [research_release_run_workspace](../MCP接口/research_release_run_workspace.md) 保全和释放。

## 输入

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `runId` | `run_<uuid>` | 是 | 要删除的 Run ID |
| `expectedVersion` | integer | 是 | 当前 Run 版本 |
| `confirmRunId` | string | 是 | 必须与 `runId` 完全一致 |
| `reason` | string | 是 | 删除原因，3 至 500 字符 |

## 输出

| 字段 | 说明 |
|---|---|
| `runId` | 已删除的 Run ID |
| `title` | Run 标题 |
| `directoryPath` | 保留的 Run 目录 |
| `deletedAt` | 删除时间 |
| `tombstoneId` | 删除痕迹 ID，可在 `dashbear run reconcile` 中核对 |
| `workspaceFilesPreserved` | 固定为 `true` |

## 内部流程

1. 校验调用方、课题是否存在、确认 ID 和乐观锁版本。
2. 保存 Run 快照并写入 tombstone。
3. 写入 `RUN_DELETED` 审计事件。
4. 删除该 Run 的 patch 和 Run 元数据。
5. 刷新父级 Run 索引；原目录成为可由对账发现的未登记目录。

该操作不删除 Run 目录、README、patch 文件、证据或普通工作区文件。

## 错误

`RUN_NOT_FOUND`、`TOPIC_NOT_FOUND`、`RUN_VERSION_CONFLICT`、`RUN_STATUS_CONFLICT`、`RUN_RELEASE_CONFLICT`、`VALIDATION_ERROR`、`PERMISSION_DENIED`。
