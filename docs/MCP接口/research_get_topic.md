# research_get_topic：读取课题

## 用途

按稳定课题 ID 读取内核数据库中的权威课题登记。

适合：

- 使用任务前确认课题目标；
- 获取更新所需的最新 `version`；
- 检查当前状态和允许动作；
- 页面刷新或 Agent 会话恢复。

不适合浏览目录、读取研究文件内容、查找任务或列出多个课题。

## 输入

```json
{
  "topicId": "top_<uuid>"
}
```

`topicId` 必须来自 `dashbear topic create` 或 `research_list_topics`。

## 在 Codex 中调用

```text
调用 research_get_topic，读取 topicId = top_...
```

## 输出

```json
{
  "traceId": "uuid",
  "topic": {
    "...": "见通用结构与错误"
  },
  "allowedActions": [
    "research_update_topic"
  ]
}
```

`allowedActions` 是当前对象状态下可继续调用的工具提示。它不能绕过服务端权限检查。

## 内部流程

1. 校验 `topicId`；
2. 查询 SQLite；
3. 课题不存在时返回 `TOPIC_NOT_FOUND`；
4. 返回 Topic 和允许动作。

这是只读调用，不写业务审计，但会在应用轨迹中记录调用。
