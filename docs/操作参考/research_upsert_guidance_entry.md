# 管理台内部经验编辑 · upsert_guidance_entry

仅由管理台调用。以下标识用于内部业务与审计。

管理台专用接口，用于新增或按乐观锁更新经验条目。Markdown 正文保存为本机版本化文件，SQLite 保存元数据和内容路径。

条目归属通用经验类别；课题专属的约定、规则和边界由该课题工作区根目录的 `AGENTS.md` 承担。

## 输入

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `entryId` | string | 否 | 省略表示新增；更新时必填。 |
| `expectedVersion` | integer | 条件 | 更新时必须等于当前版本。 |
| `categoryId` | string | 是 | 条目所属类别。 |
| `slug` | string | 是 | 类别内稳定标识。 |
| `title` | string | 是 | 条目标题。 |
| `summary` | string | 是 | bootstrap 索引中的一句话摘要。 |
| `content` | string | 是 | 完整 Markdown 正文。 |
| `taskTypes` | string[] | 否 | 适用任务类型。 |
| `stages` | string[] | 否 | 适用阶段。 |
| `artifactTypes` | string[] | 否 | 适用产物类型。 |
| `triggers` | string[] | 否 | 触发条件。 |
| `prerequisites` | string[] | 否 | 前置条件。 |
| `acceptanceChecks` | string[] | 否 | 验收检查。 |
| `status` | enum | 否 | `active`、`disabled` 或 `archived`。 |
| `source` | string | 否 | 来源说明，默认 `manual`。 |

## 行为

- 正文写入 `<内核数据>/guidance/entries/<entryId>/v<version>.md`；
- 新条目的 SQLite 版本和正文文件名版本均为 1；
- 每次更新创建新版本文件，不覆盖历史 Markdown；
- 条目 slug 在同一类别内唯一；
- 写入成功后才增加注册表版本并记录审计；
- 数据库写入失败时清理本次新建的正文文件；
- 内置条目（`builtin=true`，当前只有 `gent_work_philosophy`）拒绝写入，返回 `GUIDANCE_BUILTIN_READONLY`：它的正文与元数据由内核按仓库种子 `config/guidance/work-philosophy.md` 在每次启动时同步，不存在用户修改版。

## 输出

返回完整 `entry`，包括 `content`、`contentPath`、`version`、筛选字段和状态。
