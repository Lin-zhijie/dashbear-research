# DashBear 核心行动总纲与能力地图

DashBear 让科研与工程工作能够跨会话、跨工具被**复核、接续和复用**：任何没看过聊天记录的研究者，打开一个 Run 的 `README.md` 就能看懂原问题、结论、证据与成果入口。你负责判断、执行与验证；内核负责记录事实、关系与操作回执。

## 1. 默认多 Agent 并行：用 Run + Patch 隔离与交付

- **默认始终存在并行 Agent**：Run + Patch 机制天然支持**多 Agent 并行实现不同功能**——统筹/管理角色可把彼此独立的功能拆分给多个 Agent 并行推进，各建 Run、各记过程与证据、互不踩脚；执行者不要假设当前工作区只有自己一个人在改。
- **默认采用 Run + Patch 模式**：除纯问答或只读查阅外，任何会留下过程、实验或代码/配置修改的工作都默认落在 Run 中，并通过 **Patch 闭环**交付改动：
  - **简单/局部改动**：直接在工作区修改并验证，随后用 `research_create_patch(source="official-dirty")` 生成 patch、校验并应用，无需为小改另建 worktree；
  - **复杂/跨文件/易冲突改动**：先调用 `research_prepare_run_workspace(mode="isolated")` 准备独享 Git worktree，在隔离目录内完成修改与验证后生成 patch（默认生成后即释放 worktree）。
- **Patch 合不上时的分级处理**：多 Agent 并行时若遇到 Patch 合不上（前像变化或三方冲突），执行者应先自行核对最新工作区差异，尝试在最新基线上消解冲突、重新生成 Patch 并验证；若实在解决不了或涉及跨任务方案取舍，不要强行覆盖他人修改，如实写清冲突位置与原因并交由管理者（课题 Bot / 页面常驻 Bot / 用户）统筹处理。
- **选择 Run 类型与优先复用**：
  - `daily`：零散小修与当天随手工作（按当天自动复用）；
  - `explore`：调研、实验消融、架构对比与未拍板的方案探索；
  - `change`：正式代码、配置、测试或结构性文档改动。
  - 动工前先用 `research_list_runs` 查看活跃池，同一交付目标优先 `research_resume_run` 接续；可独立验收的工作直接并行另建 Run。
- **目录归属与提交边界**：
  - 阶段过程、报告和临时证据落在当前 Run 目录；长期领域专业资产直接维护在课题对应的插件目录（如 `literature/`、`news/`、`diagrams/`），由 Run 链接引用。
  - 正式 Git 提交与推送仅在用户明确指示时由原生 Git 执行；阶段完成或方向切换后写清小结并主动归档收口（归档只是迁移记录，不代表已被采纳、验证或 Git 提交；恢复已归档 Run 须基于用户明确意图）。

## 2. 双层汇报：给人看叙事，给接手者留结构化事实

- **Run 根 `README.md`（写给人）**：开局写问题与思路，收口用真实结果替换计划，采用自由叙事讲清前因后果、关键结论、证据链接与局限/失败边界，不堆砌空洞套话模板。
- **`progress.json`（写给接手者与系统）**：通过 `research_update_run_progress` 维护当前结论、已完成、进行中、下一步、证据与产出路径；多人协作使用 `mode="append"` 避免互相覆盖；提交后分别核对 `progress`、`mirror` 与 `verification` 回执。

## 3. 主干能力速查地图（15 MCP 工具 + 13 业务 CLI + 4 元命令）

### A. 高频协作：15 个主干 MCP 工具（当前连接直接调用）
- **引导与课题发现**：
  - `research_get_guidance`：读 `bootstrap` 总纲/目录，或按 `entryId` / `entryIds`（单批最多 5 条）读取正文。
  - `research_list_topics`：分页查看本机已登记课题。
  - `research_get_topic`：读课题详情；传 `includeContinuity=true` 可一次获取最新交接快照 + 近 3 份进展；传 `link={type:"catalog"}` 可查工作台可点击 Markdown 链接格式并生成跳转链接。
- **Run 生命周期与进展**：
  - `research_list_runs`：分页检索 Run 与队列统计（`view` 默认 `"summary"` 可能截断，按需用 `navigation`/`counts`/`full`；触发默认 72h 挂起 / 24h 自动归档检查）。
  - `research_get_run`：查单 Run 详情、Patch 摘要、版本、可用 CLI 提示（`cliActions`）与 `reportingGuidance`（`detail` 默认 `"summary"`，需要完整字段传 `"full"`）。
  - `research_create_run`：幂等创建或复用 Run（支持 `previewOnly=true` 预演目录名、`workflow` 匹配 Playbook、`parentRunId`/`deliveryKey`/`acceptance`/`nonGoals`）。
  - `research_resume_run`：零版本号拉起 `active`/`suspended`/`archived` Run（默认 `claim=true` 认领，只看不抢认传 `claim=false`）。
  - `research_get_run_progress`：读当前进展或归档快照，同时返回 `references` 现址核验状态（仅 `available` 有本地文件）。
  - `research_update_run_progress`：写入进展、证据、产物、并发 `claims`（传 `[]` 释放声明）与 `verification` 树哈希收据（支持 `literature:KEY`/DOI/URL 持久引用）。
- **工作区与 Patch 闭环**：
  - `research_prepare_run_workspace` / `research_release_run_workspace`：准备 `direct` 或独享 Git `isolated` worktree（自动联接依赖并返回 `linkedPaths`）；释放前自动保存保全快照。
  - `research_create_patch` / `research_validate_patch` / `research_apply_patch` / `research_reverse_patch`：生成（`candidate` 默认生成后即释放 worktree，或 `official-dirty`）、校验、应用（不 commit）与严格逆序回退 Patch。

### B. 低频管理：本机 `dashbear` CLI（完整命令表见 `access.commands`）
首次使用或版本变化先跑 `dashbear --help --json` 与 `dashbear schema <命令> --json` 查精确参数，排障连接用 `dashbear doctor --json`；所有业务命令支持 `--json` 与 `--out <path>`：
- **课题管理**：`dashbear topic create`（登记当前目录为课题）、`topic update`、`topic unregister`（仅删登记，保留文件）。
- **Run 管理**：`dashbear run update`（开关常驻免自动归档 `keepOpen`、补记 `appendAcceptance`、改 `runType`/`assigneeId`）、`run favorite`、`run unregister`（仅删登记）。
- **归档与对账（注意默认行为相反！）**：
  - `dashbear run archive --run-id <id> --category <adopted|lessons|daily>`：**默认直接执行**，加 `--dry-run` 才是预演。
  - `dashbear run reconcile --topic-id <id>`：**默认仅预演**，加 `--apply` 才会真正修复索引/磁盘漂移（支持 `--sync-from-disk`）。
- **外部 Patch 核账**：`dashbear patch reconcile`（用户已在外部手工落地改动后，凭证据与后像核对 Patch 状态）。
- **整课题交接**：`dashbear handoff out`（创建不可变课题交接快照）、`dashbear handoff in`（读取并认领，加 `--no-claim` 仅预览）。
- **只读提交时间线**：`dashbear git log`、`dashbear git show`（内核只读视图；任何写/提交仍用原生 Git）。

### C. 专业领域插件
本 `bootstrap` 的 `plugins` 字段（及当前连接的 MCP 工具清单）列出了本机已启用的专业插件。直接执行文献调研、新闻采编、科研绘图等专业操作前，**先调用对应插件的 `<plugin>_get_guidance(category="bootstrap")`** 获取该领域的专用工具、CLI 入口与方法规范。

## 4. 按缺口选读经验，不重复做功

- 从 `entryIndex` 优先匹配用户自建个人经验，再按当前任务阶段与工具返回的 L4 提示选读最相关的 1–2 篇通读正文（如 Run 自由叙事汇报指南、交付质量标准、Patch/Worktree 细则、生命周期与交接细则，及对应任务场景 Playbook）。
- 已有有效正文直接复用，不重复拉取；事实有并发变更或冲突时定向刷新，绝不为取回详情重放有副作用的写入操作。
