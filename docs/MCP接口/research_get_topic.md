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

## 接续课题上下文

传入 `includeContinuity: true` 时，活动课题额外返回 `continuity`。省略时保持原有响应。只读内核已有登记，不扫描文件、不认领交接、不触发 Run 同步或归档。

- 最新交接未指定接收角色时，`handoff` 包含 `createdAt` 和最多 800 字的 `summary`。无可用交接时省略。
- `runs` 按进展更新时间倒序，最多三项。每项包含 `id`、`title`、`status`、`updatedAt`、摘要 `summary`（最多 640 字）、最后一条决策 `decision` 和首条下一步 `nextStep`（各最多 300 字，缺失为 `null`）。
- 聊天记录、草稿和附件不在此接口返回。桌面端只在主聊天重建原生线程后按需组合本地问答和课题摘要。

## 引用工作台材料

可选的 `link` 让 AI 按需查找可用类型或生成链接。省略时与原调用相同。

```json
{
  "topicId": "top_<uuid>",
  "link": { "type": "catalog" }
}
```

返回的 `linkCatalog.types` 列出内置类型。`linkCatalog.plugins` 列出当前已启用插件的 `pluginId`、`kind`、`label`、`workspaceDir` 与 `extensions`。使用插件装载时的注册清单。路径热插拔随内核刷新，清单改写随实例重启生效。

生成时将 `link` 换成下表中的对象，路径与 ID 都传原文。返回 `link.label` 和 `link.href`。在 Markdown 中可用 `[阅读原文](<返回的 href>)`，自行替换显示文字。不要把链接重复编码。

| 类型 | link 示例 | 定位规则 |
| --- | --- | --- |
| 网页 | `{"type":"web","url":"https://example.com/paper"}` | HTTP 或 HTTPS，保留原地址 |
| 文件 | `{"type":"file","path":"资料/样本.csv","anchor":"L12"}` | 相对课题根，可选行号或标题 |
| 任务 | `{"type":"run","runId":"run_…","path":"README.md","anchor":"结论"}` | 使用真实任务 ID，可选任务内相对路径与段落 |
| 会话 | `{"type":"session","sessionId":"…","messageId":"…"}` | 进入完整会话，可选具体消息 |
| 插件对象 | `{"type":"plugin","pluginId":"atlas","kind":"map","key":"A/B","path":"maps/图.svg"}` | 示例插件需在目录中，使用真实对象键。可选原文件路径、正整数 `page` 或 `anchor` |

生成器检查地址格式和已装配的插件类型。文件是否存在、会话是否可见、插件是否能定位到具体对象，由工作台在点击时核验。地址不携带来路会话或发送权限。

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
