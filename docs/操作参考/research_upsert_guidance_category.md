# 管理台内部经验编辑 · upsert_guidance_category

仅由管理台调用。以下标识用于内部业务与审计。

管理台专用接口，用于新增或按乐观锁更新科研经验类别。只允许 `user-ui` 调用方。

只维护通用经验类别：不再接受 `scope` 或 `topicId`，也不能新增或更新课题专属类别。

## 输入

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `categoryId` | string | 否 | 省略表示新增；更新时必填。 |
| `expectedVersion` | integer | 条件 | 更新时必须等于当前版本。 |
| `slug` | string | 是 | 稳定类别标识，例如 `paper_writing`。 |
| `title` | string | 是 | 显示名称。 |
| `description` | string | 是 | 类别维护什么经验。 |
| `useWhen` | string | 是 | Agent 何时应查询该类别。 |
| `taskTypes` | string[] | 否 | 适用任务类型。 |
| `status` | enum | 否 | `active`、`disabled` 或 `archived`，默认 `active`。 |
| `priority` | integer | 否 | 索引排序优先级。 |

## 行为

- 新类别生成稳定 `gcat_...` ID，初始版本为 1；
- 更新必须提供正确的 `categoryId` 和 `expectedVersion`；
- slug 全局唯一；
- 任何写入都增加注册表版本并写入 `guidance_audit`；
- 停用或归档不会删除已有条目。

## 输出

```json
{
  "traceId": "trace_...",
  "category": {
    "id": "gcat_...",
    "slug": "paper_writing",
    "version": 1,
    "status": "active"
  }
}
```
