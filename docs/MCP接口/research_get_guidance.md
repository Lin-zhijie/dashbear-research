# research_get_guidance

主动读取 DashBear 私有科研经验。该工具不直接修改 Agent 上下文；Agent 必须主动调用，并根据返回索引继续查询。

在能力暴露协议中，`bootstrap.philosophy` 是第二层对外科研设计哲学，`bootstrap.instructions` 是第三层输出、权限和安全边界，关键工具返回体中的即时引导为第四层。

经验库只维护跨课题复用的通用经验，不再区分作用域。课题专属的约定、规则和边界由该课题工作区根目录的 `AGENTS.md` 承担。

每个条目都有稳定 `entryId`。通用科研哲学本身也是一条普通条目，当前稳定编号为 `gent_work_philosophy`；它是内核内置条目（`builtin=true`），默认值来自仓库种子，管理台可覆写或恢复。

## 输入

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `category` | string | 否 | 默认 `bootstrap`。普通查询传类别 ID 或 slug；`admin` 仅管理台可用。 |
| `entryId` | string | 否 | 按稳定条目 ID 直接读取单条正文；提供时优先于普通类别查询。 |
| `taskType` | string | 否 | 主要筛选维度，例如 `ppt_creation`、`paper_writing`。 |
| `stage` | string | 否 | 任务阶段，例如 `outline`、`draft`、`review`。 |
| `artifactType` | string | 否 | 产物类型，例如 `pptx`、`docx`、`pdf`。 |
| `query` | string | 否 | 便于审计和人工排查的查询描述，不参与向量检索。 |
| `entryIds` | string[] | 否 | 非空时按稳定编号跨类别批读，最多输入 50 个编号，空数组等同省略。 |
| `topicId` | string | 否 | 仅用于学习轨迹归因，省略时沿用调用方最近绑定的课题，未绑定则归到全局。 |

输入严格校验，不接受 `scope`。先处理管理台专用的 `admin`，其余请求按 `entryId`、非空 `entryIds`、启动目录或普通分类的顺序分派。

## bootstrap

### 只读取通用经验

```json
{
  "category": "bootstrap",
  "entryIds": []
}
```

bootstrap 返回：

- `philosophy`：面向 Agent 的对外科研设计哲学完整正文；
- `philosophyEntryId`：该哲学条目的稳定编号；
- `entryIndex`：完整启用经验目录，动态生成；每项包含稳定 `id`、名称、摘要、`categoryId`、类别信息、`triggers`、`taskTypes`、`stages`、`artifactTypes`、前置条件及验收检查、内置标记 `builtin`，不含 `content`；
- `categories`：类别说明，包含 `id`、`slug`、`title`、`description`、`useWhen`、`taskTypes` 等类别元数据，**不包含 `entries`**；
- `registryVersion`；
- `access.commands` 从主干命令表生成完整命令名，保留 `access.cli` 的业务映射和 `access.help` 入口。`access.hint` 提醒首次使用或换版后先查 `dashbear --help --json`，再按需查 `dashbear schema <命令> --json`。MCP 工具以当前连接的 `tools/list` 为准。插件能力在对应插件的启动指导中查阅。
- `instructions`：输出、权限、安全和授权边界，不承载科研工作流程。

bootstrap 不返回所有经验正文。它组合的是动态目录与通用哲学正文；其他条目按类别、单个或多个编号读取。

目录只包含启用类别下的启用条目，排除停用和归档条目；不受 `taskType`、`stage` 和 `artifactType` 筛选影响。指定 `entryId` 或非空 `entryIds` 会切换为正文读取。新增或更新经验后，下次 bootstrap 自动反映，无需修改 `philosophy`。哲学只负责查阅时机与选择规则。

兼容性：bootstrap 消费方应从 `entryIndex` 获取条目，用 `categoryId` 关联类别说明；此前读取 `categories[].entries` 的调用方需要迁移。此调整仅作用于 bootstrap，分类、单条及 admin 模式仍返回 `categories[].entries`，管理台编辑数据结构不变。

## 分类查询

```json
{
  "category": "ppt_creation",
  "taskType": "ppt_creation",
  "stage": "outline",
  "artifactType": "pptx",
  "entryIds": []
}
```

只返回启用类别中符合场景的启用条目，并包含 Markdown `content`。

类别 slug 全局唯一；也可以直接传 `categoryId` 精确读取。

## 按稳定条目编号读取

```json
{
  "category": "bootstrap",
  "entryId": "gent_work_philosophy",
  "entryIds": []
}
```

`entryId` 模式返回单条完整条目：

- `mode` 为 `entry`；
- `entry` 包含完整 Markdown `content`；
- `entryIndex` 只包含该条目的摘要。

## 批量读取指定条目

创建或接续任务的即时提醒（L4）会把同一动作推荐的多篇经验合成一条 `nextRead` 调用，每组最多五篇，单篇继续用 `entryId`。直接将 `arguments` 传给本工具即可。

```json
{ "entryIds": ["gent_wf_code_change", "gent_usage_narrative_report"] }
```

批读返回 `mode: "entries"`，即使全部缺失、未传类别或显式指定 `bootstrap`。普通分类和场景过滤均不参与。按编号首次出现的顺序去重，跨类别正文仅在顶层 `entries` 返回一次，`entryIndex` 只含摘要，`categories` 为空数组。

- 前五个有效条目共享 48,000 个 UTF-16 代码单元的正文预算。整篇放不下时不截断，保留摘要、标记 `contentOmitted: "budget"`，剩余容量可用于后面的短文。第五个有效条目之后也只给摘要。
- `missingEntryIds` 逐项列出未交付正文的 `{ entryId, reason }`。编号不存在或读取时正文不可用为 `not_found`，条目或所属分类停用、归档为 `inactive`，超过条数或正文预算为 `over_budget`。前两类不返回摘要。全部成功时列表为空。
- 审计类别和学习轨迹模式均为 `entries`，只有完整交付的正文计入实读。需要预算外全文时可按单个编号读取。

## admin

`admin` 返回全部通用经验的类别、条目和正文，只允许 `user-ui` 调用方：

```json
{
  "category": "admin",
  "entryIds": []
}
```

Agent 调用 `admin` 会得到 `PERMISSION_DENIED`。

## 输出形态

```json
{
  "traceId": "trace_...",
  "registryVersion": 3,
  "mode": "bootstrap",
  "philosophy": "...",
  "philosophyEntryId": "gent_work_philosophy",
  "entryIndex": [
    {
      "id": "gent_work_philosophy",
      "categoryId": "gcat_general",
      "categorySlug": "general",
      "title": "DashBear 科研工作哲学"
    },
    {
      "id": "gent_...",
      "categoryId": "gcat_experiment",
      "categorySlug": "experiment_analysis",
      "title": "实验分析经验"
    }
  ],
  "instructions": ["..."],
  "categories": [
    { "id": "gcat_general", "slug": "general", "title": "通用科研工作方法", "useWhen": "开始实质任务时" },
    { "id": "gcat_experiment", "slug": "experiment_analysis", "title": "实验分析方法", "useWhen": "分析实验结果时" }
  ]
}
```

上例省略版本和管理元数据，仅展示目录与类别通过 `categoryId` 关联的方式。

每次查询写入 `guidance_queries`，记录调用方、类别、条目 ID、场景参数和返回条目 ID。

管理台的“读取接口原始输入输出”面板直接展示本工具的 MCP arguments 和 structuredContent，便于查看完整裸 JSON。

读取 bootstrap 可一次获得工作规则和当前可用经验目录，后续按条目或类别取得正文；目录不替代项目事实、实际读取记录或方法有效性验证。
