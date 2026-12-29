# research_list_runs

在全部已登记任务中搜索并按时间分页。已知 ID 时可直接[读取任务](research_get_run.md)或[原地接续](research_resume_run.md)。未登记目录和未确认创建的预留只在[检查任务目录](../操作参考/research_reconcile_runs.md)时核对。

## 输入

所有参数都可以省略。

| 字段 | 取值和含义 |
|---|---|
| `topicId` | `top_<uuid>`，指定课题。省略时查询可见课题。 |
| `sortBy` | `activity` 按最近活动（默认），`created` 按创建时间。 |
| `direction` | `desc` 从新到旧（默认），`asc` 从旧到新。时间相同时按 ID 同向排序。 |
| `runType` | `explore`、`change` 或 `daily`。 |
| `search` | 最多 200 字符，匹配 ID、标题、目标、slug、交付键、标签和分类。 |
| `favorite` | `true` 只看收藏，`false` 只看未收藏。省略时全部显示。 |
| `view` | MCP 默认 `summary`。另可取 `navigation`、`counts`、`full`。 |
| `limit` | 每页 1 至 100 条，默认 20。 |
| `cursor` | 原样传入上次返回的 `nextCursor`。更换课题、筛选或排序后从第一页重新查询。 |

例如，按创建先后查找目标中含“温差”的任务。

```json
{
  "topicId": "top_11111111-1111-4111-8111-111111111111",
  "view": "navigation",
  "search": "温差",
  "sortBy": "created",
  "direction": "asc"
}
```

## 返回

- `total` 是本次筛选匹配的总条数，独立于分页。
- `stats.total` 是所选课题范围内的任务总数。`stats.recent` 是近 7 天有活动的任务数，含新建，每条只计一次。两者均不受类型、搜索或收藏筛选影响。
- `stats.windowStart` 和 `stats.asOf` 给出统计窗口。按内核时区从今天往前第 6 天零点算到查询时刻，返回 ISO 时间。
- `items` 是当前页。还有下一页时返回 `nextCursor`。并发新增或更新可能改变顺序，跨页合并时按 ID 去重，需要最新结果时从头刷新。

| 视图 | 内容 |
|---|---|
| `summary` | 当前页摘要，较长的目标和下一步可截断并带标记。 |
| `navigation` | 每行 `items[].run` 包含 `id`、`topicId`、`title`、`runType`、`directoryPath`、`relativeDirectory`、`version`、`favorite`、`createdAt`、`lastActivityAt`、`candidateStatus` 和 `patchCount`。补丁数含所有补丁，不含明细。 |
| `counts` | 只返回计数和时间窗口，`items` 为空，无下一页。 |
| `full` | 当前页的完整摘要，包括进展、补丁、验收和可用操作。单条字段见[读取任务](research_get_run.md)。 |

## 活动与接续

创建时 `lastActivityAt` 等于 `createdAt`。进展、决策、证据或成果引用有实质变化，工作台保存了内容有变化的任务报告，或补丁事实改变时推进最近活动时间。浏览、搜索、收藏、改名、只认领、同步和清理均不刷新。`updatedAt` 可以因元数据变化而更新，不能用它代替活动时间。

列表不触发清理或漂移检查。历史 `runs/archive/<类别>/…` 只是旧存放位置，按原 ID 和实际路径核对后即可读写。修改旧脚本时移除 `queue`、`status`、`includeArchived`，读取 `total` 与 `stats` 获取计数。

## 清理策略

创建、复用、接续和准备工作区时，先查看返回的 `cleanupPolicy`。设置按本机生效，以下为初始值。

| 字段 | 初始值 | 范围 |
|---|---|---|
| `tmpCleanupEnabled` | `true` | 清理 Run 根 `tmp/` 中的临时内容，收藏不豁免。 |
| `tmpIdleHours` | `24` | 1 至 8760 小时。从最近实质活动和临时内容最后写入中较晚者起算。 |
| `cleanupEnabled` | `false` | 整条清理未收藏任务。包括报告、证据、产物、补丁和登记，不回退已应用的修改。 |
| `retentionDays` | `30` | 正整数。自最近实质活动算满连续天数，每天按 24 小时计。 |

到期后还要核验占用、路径和磁盘变化。受管候选工作区使用专用释放流程。临时区只放可重建且无人依赖的内容。需要跨会话保存的证据放 `evidence/`，成果和检查点放 `artifacts/`。需长期保留的唯一材料另存到课题正式目录。详见[管理台](../管理台.md#任务清理)。
