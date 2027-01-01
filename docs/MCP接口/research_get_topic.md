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

传入 `includeContinuity: true` 时，活动课题额外返回 `continuity`。省略时保持原有响应。只读内核已有登记，不扫描文件、不认领交接、不触发 任务清理。

- 最新交接未指定接收角色时，`handoff` 包含 `createdAt` 和最多 800 字的 `summary`。无可用交接时省略。
- `runs` 按进展更新时间倒序，最多三项。每项包含 `id`、`title`、`updatedAt`、摘要 `summary`（最多 640 字）、最后一条决策 `decision` 和首条下一步 `nextStep`（各最多 300 字，缺失为 `null`）。
- 聊天记录、草稿和附件不在此接口返回。桌面端只在主聊天重建原生线程后按需组合本地问答和课题摘要。

## 引用工作台材料

可选的 `link` 让 AI 按需查找可用类型或生成链接。省略时与原调用相同。

```json
{
  "topicId": "top_<uuid>",
  "link": { "type": "catalog" }
}
```

返回的 `linkCatalog.types` 列出可生成的链接类型。`linkCatalog.usage` 说明每种类型的用途，只有 `catalog` 查询会返回。先确定材料归属，再选择一个能直达它的链接。专业插件里的任务和报告仍用 `plugin`。轻预览与完整工作台共用同一对象身份。插件取自内核装载时的注册清单，路径热插拔随内核刷新，清单改写随实例重启生效。

- `linkCatalog.views` 逐项给出 `view` 和 `label`。内置工具包括 `overview`、`tasks`、`reports`、`files`、`git`、`terminal`。已启用且有嵌入界面的插件提供 `plugin:<pluginId>`，无须注册专家或对象类型。
- `linkCatalog.plugins` 逐项给出 `pluginId`、`kind`、`label`、`workspaceDir` 与 `extensions`。这些是支持的对象类型。具体对象的 `key` 从材料或插件的实际结果取得。

生成时将 `link` 换成下表中的对象，路径与 ID 都传原文。返回 `link.label` 和 `link.href`。在 Markdown 中可用 `[阅读原文](<返回的 href>)`，自行替换显示文字。不要把链接重复编码。

在 DashBear 桌面端的聊天中，研究者明确要求打开或定位时，助手可将本课题的 `link.href` 原样传给席位工具 `dashbear_open_pane`。报告列表可直接传 `{"href":"dashbear://view/reports"}`。可用类型为 `view`、`report`、`file`、`run`、`plugin`。生成链接本身不会打开页面。外部 MCP 客户端继续使用链接。

| 类型 | link 示例 | 定位规则 |
| --- | --- | --- |
| 工具页 | `{"type":"view","view":"tasks"}` | 打开任务页。选择 `terminal` 只显示当前课题会话的终端面板，不接受命令 |
| 插件工作台 | `{"type":"view","view":"plugin:atlas"}` | 按目录中的页面标识打开完整工作台，可能保留此前的阅读现场 |
| 网页 | `{"type":"web","url":"https://example.com/paper"}` | HTTP 或 HTTPS，保留原地址。会话内优先在内置浏览器打开 |
| 文件 | `{"type":"file","path":"资料/样本.csv","anchor":"L12"}` | 相对课题根，可选行号或标题 |
| 重大报告 | `{"type":"report","path":"reports/阶段总结"}` | 报告文件或套件目录，在右栏报告阅读页打开。编辑和附件用文件链接 |
| 任务 | `{"type":"run","runId":"run_…","path":"README.md","anchor":"结论"}` | 在「任务」中打开。省略路径时打开任务 README.md。定位章节或交付物时传入任务内相对路径和可选锚点 |
| 会话 | `{"type":"session","sessionId":"…","messageId":"…"}` | 切换到指定会话，可选具体消息。与右栏材料导航分开 |
| 插件对象 | `{"type":"plugin","pluginId":"atlas","kind":"map","key":"A/B","path":"maps/图.svg"}` | 示例插件需在目录中，使用真实对象键。可选原文件路径、正整数 `page` 或 `anchor` |

生成器检查地址格式、工具页与已装配的插件类型。工具页地址形如 `dashbear://view/tasks?topic=…` 或 `dashbear://view/plugin/atlas?topic=…`，只接受课题参数。文件是否存在、会话是否可见、插件是否能定位到具体对象，由工作台在点击时核验。只有目标阅读器支持时才能定位到页码或锚点。地址不携带来路会话或发送权限。

在桌面端的「AI 指导中心 → Bot 定制 → 助手指令」可查看共同引导和「按需附加示例」中的右栏插件链接目录。主副课题 Bot 与执行会话在首轮、目录变化或压缩后收到当前可用页面和对象类型。每轮的右栏位置只描述当时正在看的材料，不能据此推断所有局部位置都有直达链接。外部客户端用上述 MCP 入口查当前目录。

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
