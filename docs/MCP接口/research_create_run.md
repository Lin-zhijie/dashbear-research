# research_create_run

创建 `explore`、`change` 或 `daily` Run。

## 输入

| 字段 | 类型 | 必填 | 默认值 | 说明 |
|---|---|---|---|---|
| `topicId` | `top_<uuid>` | 是 | | 所属课题 |
| `runType` | enum | 是 | | `explore`、`change`、`daily` |
| `title` | string | 是 | | Run 标题 |
| `goal` | string | 是 | | 目标和交付意图 |
| `slug` | string | 否 | 由标题推导 | 目录名片段 |
| `categories` | string[] | 否 | `[]` | 分类标签 |
| `tags` | string[] | 否 | `[]` | 检索标签 |
| `workspaceMode` | enum | 否 | `auto` | `auto`（解析为 `direct`）、`none`、`direct`、`isolated` |
| `idempotencyKey` | string | 是 | | 同一调用方内唯一 |
| `deliveryKey` | string | 否 | | 建议的稳定交付身份；同一课题内相同键和目标复用同一个 Run |
| `parentRunId` | `run_<uuid>` | 否 | | 建议的父 Run，同一课题 |
| `acceptance` | string[] | 否 | `[]` | 推荐的验收标准；不阻塞创建 |
| `nonGoals` | string[] | 否 | `[]` | 明确不处理的范围 |
| `forceReason` | string | 否 | | 保留字段，当前无 WIP 或归档积压上限需要突破 |

`auto` 现在解析为 `direct`：Run 默认直接在正式工作区工作，不再默认给每个 Run 一个独享 worktree。独享 worktree 的唯一目的是生成 patch，需要时显式调用 `research_prepare_run_workspace` 准备一个干净工作区。默认解析出的工作区准备失败只降级并写入 `warnings`，不回滚已创建的 Run；显式指定的模式失败照实抛出。独享 worktree 会把官方工作区的依赖目录以联接方式接入，生成 patch 与计算工作区树哈希时自动排除这些联接。

验收标准和稳定 `deliveryKey` 是**推荐**：登记它们有助于他人理解目标、避免同一交付因重试、换标题或换 Agent 被重复创建，但都不强制，缺失也不阻塞创建。

Run 创建没有 WIP 或归档积压上限，也不要求 `forceReason`。治理积压应先处理，但内核不会因此阻止创建。

Run 类型不决定是否需要 patch，改动性质才决定。内核没有路径权限分级，也不按路径给出流程：

| 情形 | 建议工作区 | 正式化方式 |
|---|---|---|
| 小改动、小修小补 | `direct` | 归 `daily`，用 `source="official-dirty"` 生成 patch 后应用 |
| 需要复核与回退的正式修改 | 按需 `isolated` | 独享 worktree 中的修改和已验证 patch |
| 迁移文件、依赖锁文件、构建产物 | `direct` | 由工具生成或执行后无法回退，直接改并在进展里写清影响与回滚方式 |
| 大规模目录搬迁、数据重排 | `direct` | Git diff、搬迁清单、路径映射与哈希 |

上表是建议，不是门禁：内核不阻止任何操作。Agent 可以按改动本身判断，也可以在进展中说明选择理由。目录整理、文件搬迁、数据重排和正式文档整理通常使用 `direct`，不要为了流程完整把这类工作转换成大型 patch。

## 输出

- `run`：完整 Run；
- `reused`：daily 桶或幂等重放时为 `true`；
- `workspace`：选择 `direct` 或 `isolated` 时返回路径、基线和版本；`isolated` 还返回 `linkedPaths`，列出本次接入的依赖联接；
- `readmes`：Agent 必须维护的 README 清单，只包含实际存在的目录。
- `warnings`：治理提示，例如活跃池复用提醒；不阻止创建。
- `reuseCandidates`：活跃池里可接手的旧 Run（最多 5 个），每条含 `runId`、标题、目标、状态、处置、相对目录、最近活动时间和可直接照抄的 `resume`（`tool` 与 `arguments`）；已归档的 Run 不再作为复用候选；
- `backlog`：课题未处理完的 Run 概况（`active`、`closedUnarchived`、`archived`、`total`）；
- `workflowGuidance`：改动怎样成为正式结果的即时引导（纯建议，不构成门禁），包含四段：
  - `runTypeChoice`：`hint` 说明 Run 类型由 Agent 判断（小改动不新建 Run，直接复用当天 `daily`），`daily` 说明同一个 `daily` 承载当天全部小改动、每个语义一个 patch；
  - `patchFirst`：`hint` 说明所有修改优先走 patch，`exceptions` 列出不适用 patch 的情形（数据库迁移文件、依赖锁文件与构建产物、大规模目录搬迁或数据重排、`runs/**/tmp/**` 等临时内容）；
  - `lightPatch`：`hint` 说明小改动不必新建 worktree，`createPatch` 给出可直接照抄的 `research_create_patch` 调用模板（含当前 `runId`、`expectedVersion`、`source: "official-dirty"`、`validateAfterCreate: true`）；
  - `dailyReport`：`daily` 承载多个 patch 时逐 patch 维护作用说明的写法建议。
- `reportingGuidance`（可选）：新建 Run 时返回（复用已有 Run 时仅在任务报告尚未完成或进展尚未更新时返回），给出双层记录职责与可执行的写作节奏（纯建议，不构成门禁），包含：
  - `scenario`：`new-run`（开局 + 收口两次写作）或 `existing-run`（本轮只写一次）；判定依据是进展是否仍为初始版本且任务报告尚未完成；
  - `writeCount`：本轮预计写报告次数，`new-run` 为 `2`，`existing-run` 为 `1`；
  - `reportPhases`：逐阶段写清「什么时候写、这一阶段必须覆盖什么」。`new-run` 含两段：开局（动手前先写背景与前因、朴素需求、规划，写完再开始动手）与收口（全部做完并验证后写结果中的落地事实与汇报）；`existing-run` 只有一段本轮收口；
  - `appendPolicy`：已有 Run 上继续改时的落笔规则——破坏性或需全文一致的内容直接改写原段落并自查旧结论残留；追加性质的内容在对应章节末尾追加带轮次的小节；同一轮只写一次，判断不清按追加处理；
  - `reportContentContract`：报告必须维护与不必承写的内容清单（背景与触发、朴素需求、规划与取舍、落地事实、验证证据与未验证边界、结论与下一步；`## 报告索引` 与 `## 一级资产` 必须同步；命令流水与高频微观改动放 `evidence/` 与结构化标注）；
  - `readmePath`、`readmeStatus`、`progressVersion`；
  - `taskReportResponsibilities`：任务报告（Run 根 `README.md`）对人的职责（前因后果与叙事链、对人阅读引导、`## 报告索引` 列出规划/需求/设计/调研/验收等子报告、`## 一级资产` 登记直接文件与子目录）；
  - `structuredAnnotationResponsibilities`：结构化标注（`progress.json`）对 AI 接续与内核治理的职责；
  - `recommendedSections`：推荐叙事章节清单（背景与前因、朴素需求、目标、范围、规划、方案与推进、结果、报告索引、一级资产；自由叙事，非强制门禁）；
  - `hint`：一段可直接执行的行动指引（新建 Run 会明确「先写报告再动手，本轮共写两次」；已有 Run 会明确「本轮只写一次」与直改/追加口径）；
  - `updateProgressTemplate`（可选）：当 `progress` 仍为初始版本时附带可照抄的 `research_update_run_progress` 调用模板。

每个 README 任务包含：

- `path`；
- `scope`；
- `requiredSections`，至少包含 `## 内容` 或 `## 结果` 以及 `## 一级资产`；
- `assets`，当前目录直接包含的文件和目录；
- `missingAssets`；
- `status`。

一级资产使用 Markdown 相对链接登记。目录资产可以链接到 `目录/` 或 `目录/README.md`。目录为空时写入“当前无一级资产。”

## 调用示例

输入（新建一个 `change` Run）：

```json
{
  "topicId": "top_11111111-1111-4111-8111-111111111111",
  "runType": "change",
  "title": "区分降雨与仪器缺测",
  "goal": "更新筛选规则并对比两次夜间温差分析的结果",
  "slug": "night-temperature",
  "workspaceMode": "auto",
  "idempotencyKey": "night-temperature-2026-12-10",
  "acceptance": ["分别列出降雨和缺测日期", "复算后保留新旧结果对照表"],
  "nonGoals": ["不修改原始观测文件"]
}
```

输出（节选，只保留与本说明相关的字段）：

```json
{
  "run": { "id": "run_22222222-2222-4222-8222-222222222222", "status": "active", "runType": "change", "version": 1,
           "relativeDirectory": "runs/change/2026-12-10-09-night-temperature" },
  "reused": false,
  "readmes": [{ "path": "runs/change/2026-12-10-09-night-temperature/README.md", "scope": "run", "status": "pending",
                "requiredSections": ["## 内容 或 ## 结果", "## 一级资产"], "missingAssets": [] }],
  "warnings": [],
  "reuseCandidates": [],
  "backlog": { "active": 7, "archived": 120, "total": 130 },
  "workflowGuidance": { "runTypeChoice": { "hint": "…", "daily": "…" }, "patchFirst": { "hint": "…", "exceptions": ["…"] }, "lightPatch": { "hint": "…", "createPatch": { "tool": "research_create_patch", "arguments": { "source": "official-dirty" } } }, "dailyReport": "…" },
  "reportingGuidance": {
    "scenario": "new-run",
    "writeCount": 2,
    "reportPhases": [
      {
        "phase": "开局（动手前）",
        "when": "创建 Run 后、开始检索、改代码或跑实验之前，先写完这一次再动手。",
        "mustCover": ["背景与前因：为什么发起、触发问题与前置背景。", "朴素需求：用户原话式诉求要点，不提前翻译成技术方案。", "规划：打算怎么做、路线与备选、验收方式与已知边界。"]
      },
      {
        "phase": "收口（全部做完后）",
        "when": "本轮工作全部做完并验证之后，再写第二次。",
        "mustCover": ["结果·落地：改了哪些文件/接口、生成并应用了哪些 patch。", "结果·汇报：做到了什么、未验证边界、风险与下一步。", "补齐报告索引与一级资产并移除 pending 标记。"]
      }
    ],
    "appendPolicy": [
      "破坏性修改（推翻既有结论、结论反转、需全篇统一）→ 直接改写原段落，改完自查旧结论残留。",
      "追加性质修改（新一轮实验、补充证据、追加验收记录）→ 章节末尾追加带轮次的小节，保留历史。",
      "同一轮只写一次报告：先做完并验证，再一次性落笔。"
    ],
    "reportContentContract": [
      "必须写：背景与触发、朴素需求、规划与取舍、落地事实、验证证据与未验证边界、结论与下一步。",
      "必须写：`## 报告索引` 与 `## 一级资产` 同步。",
      "不要写：逐条命令流水与高频微观改动（放 evidence/ 与结构化标注）。"
    ],
    "readmePath": "runs/change/2026-12-10-09-night-temperature/README.md",
    "readmeStatus": "pending",
    "progressVersion": 1,
    "recommendedSections": ["背景与前因", "朴素需求", "目标", "范围", "规划", "方案与推进", "结果", "报告索引", "一级资产"],
    "hint": "第 1 步先写报告再动手：…全部做完并验证后写第 2 次「结果」。本轮共写两次，不要边做边反复改写。",
    "updateProgressTemplate": { "tool": "research_update_run_progress", "arguments": { "runId": "run_22222222-2222-4222-8222-222222222222", "expectedVersion": 1, "summary": "开始推进：…" } }
  }
}
```

同一份返回体在「已有 Run 上继续改」时，`reportingGuidance` 变为 `"scenario": "existing-run"`、`"writeCount": 1`，`reportPhases` 只剩「本轮收口（只写一次）」一段，`hint` 提示本轮只写一次并给出直改/追加口径。

## 目录

```text
runs/<runType>/YYYY-MM-DD-NN-slug/
├── README.md
├── run.json
└── contract.json
```

创建 Run 时只生成以上三个文件。以下目录是按需目录，在首次真正使用时才创建：

```text
├── docs/
├── inputs/
├── evidence/
├── artifacts/
├── patches/
├── releases/
└── tmp/
```

`docs`、`inputs`、`evidence` 和 `artifacts` 由 Agent 首次写入内容时创建；`tmp/` 在准备隔离工作区时创建，官方工作区 patch 使用的临时 index 用完后会删除空的 `tmp/`；`patches/` 在创建 patch 时创建；`releases/` 由 `research_release_run_workspace` 创建。目录一旦出现，下一次 `research_get_run` 就会要求对应 README。

## 内部流程

1. 校验课题、调用方、幂等键和 daily 桶；交付键命中相同目标或 daily 桶已有未归档 Run 时直接复用，不再新建。
2. 生成 `workflowGuidance`（Run 类型判断、patch 优先、小改动免 worktree 模板、daily 报告建议）。
3. 在项目当天序号中分配目录。
4. 创建数据库记录、Run 根目录和三个基础文件。
5. `direct` 直接绑定正式工作区；`isolated` 创建独享 worktree，`auto` 默认解析为 `direct`。
6. 写入 Run 镜像、审计和幂等记录。

## 限制

- 同一课题同一天同一个 daily bucket 在归档前复用；已关闭的 daily 会重新打开继续使用；
- 新建前先看 `reuseCandidates`：能接手旧 Run 就调用 `research_resume_run`，不要重复新建；
- 每次新建或复用都会写入内核运行日志（`run.created` / `run.reused`），与管理台首页的内核日志同一条流。
- `isolated` 要求课题根目录本身是 Git 仓库；
- 归档是纯迁移：只移动目录、生成清单、清理临时内容，不做交付、不产生提交，也不因交付冲突或验证失败而拒绝归档；
- 如果候选 patch 创建后最终树发生变化，必须重新创建和验证 patch。
