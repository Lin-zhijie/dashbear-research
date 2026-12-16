# research_list_topics：列出课题

## 用途

分页列出本机内核已登记的课题。用户要求登记当前项目时，使用 [dashbear topic create](../操作参考/research_create_topic.md)。登记后读取项目根目录的 `AGENTS.md`，按其中的入口加载工作指引。

适合找到已有课题、加载课题列表、按状态过滤和分页恢复。第一版没有全文搜索，不读取课题文件或任务。

## 输入

```json
{
  "cursor": "opaque-cursor",
  "limit": 20,
  "status": "active"
}
```

| 字段 | 必填 | 结构 |
|---|---|---|
| `cursor` | 否 | 上一页返回的 `nextCursor` |
| `limit` | 否 | 1–100，默认 20 |
| `status` | 否 | `active` 或 `archived` |

如果省略 `status`，返回全部可见状态。

## 在 Codex 中调用

第一页：

```text
调用 research_list_topics，limit = 20。
```

下一页：

```text
调用 research_list_topics，limit = 20，cursor = 刚才返回的 nextCursor。
```

## 输出

```json
{
  "traceId": "uuid",
  "items": [
    {
      "...": "Topic 权威结构"
    }
  ],
  "nextCursor": "opaque-cursor"
}
```

## 内部流程

1. 校验分页参数；
2. 解码并验证游标；
3. 应用可选的课题状态筛选；
4. 按 `updated_at DESC, id DESC` 执行 keyset 分页；
5. 如果存在下一页，返回不透明游标。
