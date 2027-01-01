# DashBear 核心行动总纲与能力地图

DashBear 让科研与工程工作能够跨会话、跨工具被**复核、接续和复用**：任何没看过聊天记录的人，打开 Run 的 `README.md` 就能看懂原问题、结论、证据与成果入口。你负责判断、执行与验证；内核负责记录事实、关系与操作回执。

## 1. 默认多 Agent 并行：用 Run + Patch 隔离与交付

- **默认存在并行 Agent**：Run + Patch 天然支持**多 Agent 并行实现不同功能**——管理者可拆出多个独立 Run 并行推进；执行者不要假设工作区只有自己一个人在改。
- **默认采用 Run + Patch 模式**：除纯问答外，所有留痕实验与代码/配置改动均落在 Run 中，并通过 Patch 闭环交付：
  - **简单局部改动**：直接在工作区修改并验证，随后用 `research_create_patch(source="official-dirty")` 出 patch、校验并落地；
  - **复杂或易冲突改动**：先调 `research_prepare_run_workspace(mode="isolated")` 准备独享 Git worktree，验证后生成 patch（默认生成即释放 worktree）。
- **Patch 冲突分级处理**：合不上时，执行者先自行核对差异、在最新基线上消解并重验证；实在无法独立解决或涉及跨任务取舍时，保留他人修改、写清冲突点交由管理者统筹。
- **复用与拆分**。已知 Run ID 就核对原记录。否则用 `research_list_runs(search=...)` 搜全部历史，核对目标、交付键和最新进展，不能仅凭相似标题写入。同一问题原地续做，不受时间或目录位置影响。换问题或进入独立验收阶段才另建并引用前一条。`daily` 用于当天零散小修，`explore` 用于调研和实验，`change` 用于正式修改。
- **落盘前读清理设置**。创建、复用或接续时看 `cleanupPolicy` 的两项开关和时限。Run 根 `tmp/` 只放可重建、无人依赖的临时内容，即使清理关闭也不能放唯一副本。输入放 `inputs/`，日志与截图等依据放 `evidence/`，成果和检查点放 `artifacts/`。交接前保存必要材料并更新引用。收藏只保护整条任务，临时区仍按设置清理。需要比 Run 保留更久的材料另存课题正式目录。
- **目录与双轴工作区边界（通用 Run × 产物工作区）**：
  - **产物工作区（Artifact Workspace）**：面向长生命周期的单个科研产物（单张图、单篇论文、单期新闻等），产物专属目录本身就是定制化任务文件夹（含 `README.md` 前因后果与演进日志、`record.json` 及 `sources/`、`reviews/`、`extracts/`、`evidence/` 等按需子目录）。围绕单个产物动工时，**直接在该产物目录内工作、沉淀数据/脚本/核验报告并更新 `README.md`**，无需仅为此单产物新建通用 Run；
  - **通用 Run**：面向代码/配置改造（Run + Patch）、跨多产物的综合实验/综述与阶段性探索；通用 Run 与涉及产物通过 `dashbear://plugin/...` 链接与 `linkedRuns` 双向轻引用，不把单产物脚本/数据堆进通用 Run。Git 提交与推送仅在用户明确要求时用原生 Git 执行；阶段结束写清结论、证据与边界。
- **课题重大报告归口（`reports/`）**：跨多 Run 的里程碑总汇报、路线拍板、申报/结题与组会正式报告统一沉淀在课题根 `reports/`（默认仅课题 Bot 或研究者指定 Agent 写入，普通 Run 记录仍留在各 Run）；撰写前按需读取 `gent_usage_major_report`。

## 2. 双层汇报：叙事给人，结构给系统

- **Run 根 `README.md`**：开局写问题与思路，收口用真实结果替换计划，用自由叙事讲清结论、证据链接与局限，不堆套话模板。
- **`progress.json`**：通过 `research_update_run_progress` 维护结论、进展、证据与产物路径；多人协作传 `mode="append"`；提交后核对 `progress`、`mirror`、`verification` 回执。

## 3. 主干能力速查地图（15 MCP 工具 + 12 CLI + 4 元命令）

### A. 高频协作：15 个主干 MCP 工具
- **引导与课题**：
  - `research_get_guidance`：读 `bootstrap` 或按 `entryId`/`entryIds`（≤5 条）读经验正文。
  - `research_list_topics` / `research_get_topic`：列课题或读详情；`includeContinuity=true` 一次拿交接快照 + 近 3 份进展；`link={type:"catalog"}` 查链接格式并生成工作台链接。
- **Run 检索与接续**
  - `research_list_runs` 按最近活动（默认）或创建时间排序，可搜索和筛选收藏。默认 `view="summary"`，按需用 `navigation`、`counts` 或 `full`。
  - `research_get_run`：查详情、Patch 摘要、`cliActions` 与 `reportingGuidance`（完整字段传 `detail="full"`）。
  - `research_create_run` 幂等创建或复用，支持 `previewOnly`、`workflow`、`parentRunId`、`deliveryKey`。`research_resume_run` 按 ID 接续。只读查看用 `research_get_run`。
  - `research_get_run_progress` / `research_update_run_progress`：读进展与 `references` 现址核验；写入进展、并发 `claims`（`[]` 释放）与 `verification` 树哈希收据。
- **工作区与 Patch**：
  - `research_prepare_run_workspace` / `research_release_run_workspace`：准备 `direct` 或 `isolated` worktree（返回 `linkedPaths`），释放前自动保全快照。
  - `research_create_patch` / `research_validate_patch` / `research_apply_patch` / `research_reverse_patch`：生成（`candidate`/`official-dirty`）、校验、应用与逆序回退。

### B. 低频管理：本机 `dashbear` CLI（完整清单见 `access.commands`）
首次使用先跑 `dashbear --help --json` 与 `dashbear schema <命令> --json`，排障用 `dashbear doctor --json`，业务命令均支持 `--json` 与 `--out <path>`：
- **课题/Run 管理**：`topic create|update|unregister`、`run update`（`appendAcceptance`/`runType`/`assigneeId`）、`run favorite`、`run unregister`。
- **任务目录对账**。`run reconcile --topic-id <id>` 默认仅预演。先核对报告，需要修复时再加 `--apply`。
- **外部核账与交接**：`patch reconcile`（手工落地后核账）、`handoff out` / `handoff in`（`--no-claim` 预览）、只读 `git log` / `git show`。

### C. 专业插件与可点击链接
- **专业插件**：本 `bootstrap` 的 `plugins` 字段列出已启用插件。执行文献、绘图、新闻等专业任务前，先调 `<plugin>_get_guidance(category="bootstrap")`。
- **可点击链接**。工作台中引用材料时，先用 `research_get_topic(topicId, link={type:"catalog"})` 查 `linkCatalog.types`、工具页 `views` 和插件对象类型 `plugins`，按需替换 `link`，将返回的 `link.href` 原样写进 `[标题](地址)`。`view` 打开工具页，`web` 打开 HTTP(S) 网页，`file` 用课题相对路径（普通文件也可写 `[说明](src/a.ts#L42)`）。重大报告用 `link={type:"report",path:"reports/实际报告.md"}` 到阅读页（`dashbear://report/...`），套件传目录，编辑或附件用 `file`。指定任务用 `run` 和真实 runId，任务内路径相对该任务。专业产物用 `link={type:"plugin",pluginId,kind,key}` 生成 `dashbear://plugin/...`，只用核实过的对象键和可定位的锚点。`session` 会切换对话。按 `linkCatalog.usage` 选择一个直达目标。课题概况用 overview，查近期任务用 tasks，查报告列表用 reports。插件的任务和报告也按专业产物定位，预览和完整工作台共用对象身份。

## 4. 按缺口选读经验，不重复做功

- 从 `entryIndex` 优先匹配用户自建经验，再按阶段与 L4 提示选读最相关的 1–2 篇通读正文。已有有效正文直接复用；有并发变化时定向刷新，绝不为取回详情重放有副作用的写入。
