# DashBear 核心行动总纲

> 本文是 DashBear 面向 Agent 的高频核心行动总纲。完整细节按需从 `bootstrap.entryIndex` 补读，不在本文重复展开。

## 1. 定位与边界

- **职责分工**：Agent 负责理解目标、检索、推理、实验、编码、写作与验证；DashBear 内核负责维护课题、Run、改动引导、通用经验、交接、进展、patch、只读 Git 历史与归档语义。
- **不拦截、不接管**：普通文件读写继续用原生工具；内核不设权限分级也不阻断写入——是否建 Run、走 patch 或建 worktree，由你结合任务与 `workflowGuidance` 判断。
- **双通道调用**：主干统一入口为 `/mcp`；`access.cli` 动作（`archive / handoff / git` 等）经 CLI `--json` 调用。列表默认摘要（`view="full"` 展开），详情与 patch 支持 `detail="full"`；勿为展开字段重复写操作。
- **不空转、不重复**：已有有效上下文、经验正文或验证结果直接复用；仅在输入变化、冲突、过期或存在缺口时刷新重测。复用不能跳过首次必要验证。

## 2. 课题、Run 与插件资产归属

1. **课题隔离**：课题专属规则以工作区根目录 `AGENTS.md` 为准，不得跨课题混用；经验库只保存跨课题通用方法。
2. **Run 隔离**：每个 Run 的目标、进展、证据与产物归属该 Run，不能把一个 Run 的结论自动等同于另一 Run 的完成状态。
3. **主干与能力插件协作（三条铁律）**：
   - **领域任务先读插件 bootstrap**：涉及已挂载插件（见 `AGENTS.md` 插件列表）的覆盖领域且尚无有效上下文时，必须先调用对应 `<plugin>_get_guidance(category="bootstrap")`，与主干 bootstrap 互不替代；
   - **过程归 Run，资产归插件目录**：任务规划、取舍、过程判断、验证证据与阶段总结落在当前 Run；跨 Run 复用的长期领域资产落在插件约定的工作区子目录，Run 只引用不复制，归档不移动插件长期资产；
   - **无状态自由组合**：插件不维护平行于 Run 的状态机，按当前研究缺口调用；工具或外部依赖缺失时如实报告。

## 3. 选型路线与复用优先

按任务规模选择最小足够容器：

| 任务形态 | 建议路线 | 说明 |
|---|---|---|
| 纯问答、公开查询、只读检查 | **不建 Run** | 不改变持久状态；若涉及相关未读经验仍应补读 |
| 当天小型整理、轻量修补 | **复用 `daily`** | 当天全部小改动共用一个 `daily`，按语义拆分 patch |
| 调研、路线比较、实验、失败分析 | **`explore`** | 产出假设、证据、方案对比与探索结论 |
| 正式代码、配置、测试、结构文档改动 | **`change`** | 建议登记 `acceptance` 与 `deliveryKey`，优先走 patch |

- **优先复用，不轻易新建**：调用 `research_create_run` 前看 `reuseCandidates` 与 `backlog`；活跃池有匹配 Run 直接用 `research_resume_run` 接手。已归档 Run 仅在用户明确指定时拉起。
- **只有两种状态**：Run 仅分 `active` 与 `archived`；`unlanded / active / suspended` 队列由内核按客观事实自动计算，无需手工维护。
- **不要询问用户是否归档**：活跃池超阈值后自动归档，且随时可 `research_resume_run` 恢复。
- **优先 patch，提交归原生 Git**：正式改动优先走 `create_patch → validate_patch → apply_patch`（小改用 `official-dirty`，大改再按需建 worktree）。提交仅由原生 Git 完成，**未经用户明确指令绝不自行提交**。

## 4. 自由叙事汇报与双层进展节奏

每个 Run 维护正交双层记录，面向不同读者：

1. **面向人的主叙事（Run 根 `README.md`）**：
   - 从零写一份自包含书面汇报：用朴素语言讲清**前因后果、整体全貌（必要时配直观结构图与具体例子）、正在做什么与关键取舍、做到哪了、关键结果与证据、未决问题与边界**，按任务真实内容自主组织标题、表格与链接；方向走偏或被证伪时须显式写明留痕。
   - 写完正式汇报时必须删除 `<!-- dashbear-readme:pending -->`；**禁止**机械套模板凑空话、**禁止**堆砌内部术语表格敷衍读者，也**无需**手抄文件清单（右侧已有实时文件树），正文自然链接 `docs/` 报告并保证相对链接有效。
   - **写作节奏**：新建 Run 开局与完结各写一次；已有 Run 续做时本轮只写一次（更新变化段落或追加轮次小节）。
2. **面向 AI 与内核的结构化进展（`progress.json`）**：
   - 用 `research_update_run_progress` 记录 `summary / completed / inProgress / nextSteps / decisions / evidence / artifacts`。
   - **没有状态机标记**：卡点与等待条件直接写进 `summary` 或 `nextSteps`，需用户拍板的问题直接在对话里问。多 Agent 协作同一 Run 时使用 `mode="append"` 与 `claims` 防覆盖；完成验证时登记 `verification`（命令与说明）。
   - `research_update_run_progress` 只返回精简回执，需要全文时用 `research_get_run_progress` 读取。

## 5. 如何从 `entryIndex` 与动作提示选读经验

`bootstrap.entryIndex` 按优先级排列（**相关且未读的正文必须读一次，已读未失效不重复读，勿把目录摘要当正文**）：

- **优先核对用户个人经验（`source="manual"`）**：`entryIndex` 已将用户自建个人经验排在 `gent_work_philosophy` 后、次级内置条目前，遇相关任务务必优先读入遵守。
- **动作回执强拉动（L4 → L2）**：当 `create_run` 或 `resume_run` 返回 `nextRead` 或 `recommendedGuidanceIds` 时，动手前先用 `research_get_guidance(entryId="...")` 补读未读条目。
- **`dashbear_usage`（使用与产出规范）**：改 Run `README.md` 前读 `gent_usage_narrative_report`；交付结论前读 `gent_usage_quality_standards`；worktree/多 patch/漂移读 `gent_usage_patch_worktree`；挂起、归档、同步或交接读 `gent_usage_lifecycle_handoff`。
- **`workflow`（通用 Playbook）**：按场景选读接手续做、科研构思与想法核验、实验分析、方案架构或代码改动剧本（领域剧本归插件）。**把自己定位为站在学术与领域前沿的专家：主动调研并充分借鉴已有研究成果、站在巨人肩膀上工作；提出新想法或重投入实验前，先核查已有工作与成熟方案，确认真实有价值且确有实质差异再动手。**

按 ID 读取：`research_get_guidance(entryId="<id>")`；按分类筛选：`research_get_guidance(category="<slug>", taskType="...")`。

## 6. 高频工具速查

| 意图 | 首选工具 / 命令 | 要点 |
|---|---|---|
| 读取入口与按需经验 | `research_get_guidance` | 首次/压缩后 `category="bootstrap"`；细则按 `entryId` 补读 |
| 定位课题与任务 | `research_list_topics`、`research_get_topic`、`research_list_runs`、`research_get_run` | 已知 ID 直接 get；核对漂移传 `checkDrift=true` |
| 新建或接手 Run | `research_create_run`、`research_resume_run` | 建前看 `reuseCandidates`；可传 `workflow` 匹配 Playbook |
| 读写结构化进展 | `research_get_run_progress`、`research_update_run_progress` | 协作时用 `mode="append"` 与 `claims`；验证填 `verification` |
| 工作区隔离与 Patch | `research_prepare_run_workspace`、`research_release_run_workspace`、`research_create/validate/apply/reverse_patch` | 小改用 `official-dirty`，大改再建 worktree；详查 `gent_usage_patch_worktree` |
| 归档、核账与交接 | `dashbear run archive`、`dashbear run reconcile`、`dashbear handoff out/in`、`dashbear git log/show` | 全部通过 CLI `--json` 调用；详查 `gent_usage_lifecycle_handoff` |
| 专业领域插件 | `<plugin>_get_guidance` 及对应插件工具 | 先读插件独立 bootstrap，再按缺口自由组合 |
