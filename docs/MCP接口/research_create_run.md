# research_create_run

供 Agent 预览目录、创建或复用任务（Run）。请求键标识一次调用意图，交付键标识要接续的工作。需要核查既有目录和登记时，使用 [只读对账](../操作参考/research_reconcile_runs.md)。

## 输入

| 字段 | 类型 | 必填 | 默认值 | 说明 |
|---|---|---|---|---|
| `topicId` | `top_<uuid>` | 是 | | 所属课题 |
| `runType` | enum | 是 | | `explore`、`change`、`daily` |
| `title` | string | 是 | | Run 标题 |
| `goal` | string | 是 | | 目标和交付意图 |
| `slug` | string | 否 | 由标题推导 | 目录名片段，最多 160 字符 |
| `previewOnly` | boolean | 否 | `false` | 只返回命名与复用预览 |
| `categories` | string[] | 否 | `[]` | 分类标签 |
| `tags` | string[] | 否 | `[]` | 检索标签 |
| `workspaceMode` | enum | 否 | `auto` | `auto`（解析为 `direct`）、`none`、`direct`、`isolated` |
| `idempotencyKey` | string | 是 | | 同一课题内标识一次请求，跨调用方共享，重试保持原键和参数 |
| `deliveryKey` | string | 否 | | 建议的稳定交付身份；同一课题内相同键和目标复用同一个 Run |
| `parentRunId` | `run_<uuid>` | 否 | | 建议的父 Run，同一课题 |
| `acceptance` | string[] | 否 | `[]` | 推荐的验收标准；不阻塞创建 |
| `nonGoals` | string[] | 否 | `[]` | 明确不处理的范围 |
| `forceReason` | string | 否 | | 保留字段，当前无需提供 |

`auto` 现在解析为 `direct`：Run 默认直接在正式工作区工作，不再默认给每个 Run 一个独享 worktree。独享 worktree 的唯一目的是生成 patch，需要时显式调用 `research_prepare_run_workspace` 准备一个干净工作区。默认解析出的工作区准备失败只降级并写入 `warnings`，不回滚已创建的 Run；显式指定的模式失败照实抛出。独享 worktree 会把官方工作区的依赖目录以联接方式接入，生成 patch 与计算工作区树哈希时自动排除这些联接。

验收标准和稳定 `deliveryKey` 是**推荐**：登记它们有助于他人理解目标、避免同一交付因重试、换标题或换 Agent 被重复创建，但都不强制，缺失也不阻塞创建。

仅实际新建且 `acceptance` 为空的 explore 会在 `workflowGuidance.acceptanceReminder` 收到一句建议。预览、复用、幂等重放和接续均不发送。条件已明确时建议创建时登记。之后可以[补记](../操作参考/research_update_run.md)，原数组保留。

已知目标 Run 时按 ID [原地接续](research_resume_run.md)。没有 ID 时先[检索全部历史](research_list_runs.md)，核实目标、交付键和进展。独立验收的新任务可用 `parentRunId` 关联前一条。

Run 类型不决定是否需要 patch，改动性质才决定。内核没有路径权限分级，也不按路径给出流程：

| 情形 | 建议工作区 | 正式化方式 |
|---|---|---|
| 小改动、小修小补 | `direct` | 归 `daily`，用 `source="official-dirty"` 生成 patch 后应用 |
| 需要复核与回退的正式修改 | 按需 `isolated` | 独享 worktree 中的修改和已验证 patch |
| 迁移文件、依赖锁文件、构建产物 | `direct` | 由工具生成或执行后无法回退，直接改并在进展里写清影响与回滚方式 |
| 大规模目录搬迁、数据重排 | `direct` | Git diff、搬迁清单、路径映射与哈希 |

上表是建议，不是门禁：内核不阻止任何操作。Agent 可以按改动本身判断，也可以在进展中说明选择理由。目录整理、文件搬迁、数据重排和正式文档整理通常使用 `direct`，不要为了流程完整把这类工作转换成大型 patch。

## 如何预览和安全重试

先带 `previewOnly: true` 调用，仍提供完整参数。返回 `preview.relativeDirectory`、`preview.slug`、`reused`、`warnings` 和追踪号。复用时另含 `preview.runId` 与 `preview.reason`。预览不登记、不锁号。去掉开关提交，在日期、登记与磁盘占用未变的情况下得到同一路径。旧目录已取消登记但仍占用路径时，序号顺延，旧内容保留。

例如用 `2026-06-01-09-night-study` 作标题或 slug，内核提取 `night-study`，按课题时区和当日序号重新命名。连续完整前缀可逐层识别。标题原文保留。普通日期标题、无效日历日期、时间样式或非标准片段不强拆，歧义见警告，仍沿用文件名安全化规则。若真实标题恰好符合目录格式，可单独指定语义明确的 slug。

同一课题同键重放已确认的可用结果，返回原 Run 当前登记。参数变化返回 `IDEMPOTENCY_CONFLICT`，取消登记后重放返回 `RUN_NOT_FOUND`。另一次创建用新键。同名或同目标本身不触发复用。显式交付键与目标唯一匹配且目录可用时才直接复用。多条命中时请按 ID 核对。无键 daily 按日期和桶接续无键任务。旧版回执仅按原调用方和课题兼容读取，历史不改写。

## 输出

默认提供摘要，`detail="full"` 返回完整字段。创建已发生，`warnings` 和 `reuseCandidates` 供接续判断，不能当作创建前预检。

- [`cleanupPolicy`](research_list_runs.md#清理策略) 给出本机当前两项清理开关和时限。首次写入前核对。即使关闭清理，根 `tmp/` 也只放可重建且无人依赖的临时内容。
- `run` 提供身份、目标和目录。`workspace` 描述已准备的工作区。`reused` 覆盖幂等重放、每日桶和同交付键同目标的复用。
- `reuseCandidates` 最多五条，排除本 Run、目录缺失和交付键明确不同的任务。按目标文本规范化比较，保留实验数字与技术符号。每条提供 `reason` 和 `resume`。父子关系与标签仅供关联。`backlog.total` 提供总数。
- `workflowGuidance` 提供当前动作提示、专题入口和适用模板。`reportingGuidance` 按需提供报告路径、开局或收口建议、进展版本及 `nextRead`。有成果时优先核对报告缺口。
- `readmes` 将受管索引与自由叙事分开。Run 主报告没有指定章节名，产物入口与演化事实见 [读取 Run](research_get_run.md)。目录树不需要另抄一份。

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

输出节选

```json
{
  "run": { "runType": "change", "version": 1, "relativeDirectory": "runs/change/2026-12-10-09-night-temperature" },
  "reused": false,
  "readmes": [{ "scope": "run", "status": "pending" }],
  "cleanupPolicy": { "tmpCleanupEnabled": true, "tmpIdleHours": 24, "cleanupEnabled": false, "retentionDays": 30 },
  "reuseCandidates": [],
  "reportingGuidance": {
    "scenario": "new-run",
    "writeCount": 2,
    "readmePath": "runs/change/2026-12-10-09-night-temperature/README.md",
    "recommendedGuidanceIds": ["gent_wf_code_change", "gent_usage_narrative_report"]
  }
}
```

## 目录

```text
runs/<runType>/YYYY-MM-DD-NN-slug/
├── README.md
├── run.json
├── progress.json
└── contract.json
```

创建 Run 时只生成以上四个文件。以下目录是按需目录，在首次真正使用时才创建：

```text
├── docs/
├── inputs/
├── evidence/
├── artifacts/
├── patches/
├── releases/
└── tmp/
```

`docs`、`inputs`、`evidence` 和 `artifacts` 由 Agent 首次写入内容时创建；`tmp/` 在准备隔离工作区时创建，官方工作区 patch 使用的临时 index 用完后会删除空的 `tmp/`；`patches/` 在创建 patch 时创建；`releases/` 由 `research_release_run_workspace` 创建。这些目录不要求另建 README。

## 内部流程

1. 同一台机器使用同一数据库路径的新版内核按课题串行创建。在业务库旁的专用 SQLite 锁文件上取得写锁，进程退出由操作系统释放锁。锁文件可以长期存在，勿手工删除。等锁超过 30 秒会返回 `RUN_STATUS_CONFLICT`，此时保持原键和参数重试。
2. 在短事务内查请求、交付或日常桶。新建先登记 Run、初始进展和未完成预留。预留只说明身份已分配。列表和复用建议排除未确认记录，预览同一请求、同交付或同一无交付键日常桶时提示尚未确认。随后写入基础文件、父索引并按所选模式准备工作区。
3. 核对镜像 ID、基础文件和父级入口后，在同一事务中释放预留，写入创建审计与成功回执。复用也先核对可用性，再为新的请求键记录回执。旧版与跨端导入记录兼容缺少契约、进展镜像或本机索引的情形。
4. 父索引替换失败时，仅尝试清理本次独占创建的临时文件，保留原错误。可正常回滚的失败只撤销匹配本次身份的预留与新登记，原请求可以重试。成功响应丢失时仍可凭原键重放。进程中断后若发现未确认的预留，即使目录已出现，也不推断成功。同键改参返回 `IDEMPOTENCY_CONFLICT`，原请求或同交付返回 `RUN_STATUS_CONFLICT`，请用 [只读核对](../操作参考/research_reconcile_runs.md) 查看 `pendingCreations`，不要换键强行重试。旧回执若指向不可用目录也会报告冲突，不补建或改写历史。

例如甲正在替换父索引，乙使用不同请求键接续同一交付。乙等待甲完成。若甲回滚，乙可正常创建，后续甲以原键重试时接续乙已经完成的结果。若甲被强制终止，乙得到未完成提示。不同交付仍可独立创建。

## 限制

- 无交付键的 daily 使用同一天的同一个无键桶。跨端同桶多条保留独立身份。
- 按需核对已有任务。正交目标可以独立推进，写入冲突关注 `summary.signals.overlappingPaths`；
- 每次新建或复用都会写入内核运行日志（`run.created` / `run.reused`），与管理台首页的内核日志同一条流。
- `isolated` 要求课题根目录本身是 Git 仓库；
- 如果候选 patch 创建后最终树发生变化，必须重新创建和验证 patch。

重试应复用原请求键。新交付应提供独立交付键和新请求键，预览路径不代表任务已创建。
