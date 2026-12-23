# Run 生命周期、队列治理、跨端同步与课题交接

> 本文承接《DashBear 核心行动总纲》中关于 Run 队列计算、挂起/自动归档、可逆归档、漂移核账、跨端只读同步与整课题交接（handoff）的完整规则。常规日常推进无需通读，涉及治理、接手或交接时按需查阅。

## 1. 状态与治理队列模型

Run 只有两个正式状态，不再设「已关闭 / 已完成 / 已取消」等中间状态：
- **`active`**：已打开，可随时推进或接手；
- **`archived`**：已迁入长期归档区，进展报告冻结，拉起后恢复可写。

处置（disposition）表示成果去向：`adopted`（正式采纳）、`lessons`（失败/放弃/未采纳经验）、`daily`（日常完成），归档时由所选类别直接确定。

治理队列由内核按客观事实计算，Agent **不需要声明或维护任何队列状态**（通过 `research_list_runs` 与 `research_get_run` 的 `queue` 字段查看）：

| 队列 | 含义 | 判定依据 | 计时与自动出口 |
|---|---|---|---|
| `unlanded`（未落地） | 有对 Run 目录以外的改动尚未落地 | 存在未应用 patch（已创建、已校验或已回退） | 超过挂起阈值无活动 → 转为 `suspended`，**不自动归档** |
| `active`（活跃中） | 开放的 Run 池，可随时接手复用 | 不存在未应用 patch | 超过自动归档阈值无活动 → **由内核自动归档** |
| `suspended`（已挂起） | 需要人或 AI 处理的断点 | `unlanded` 超过挂起阈值无真实活动 | 仅为标记，任何真实活动即刻解除 |
| `archived` / `unregistered` | 长期去向已定 / 磁盘未登记目录 | 由归档状态与登记表决定 | — |

**计时与阈值规则**：
- 计时一律按**最后活动时间**，不按创建时间；
- 挂起与自动归档两个阈值均可通过工作区 `.dashbear/governance.json` 覆盖（默认取值以 `research_list_runs` 接口文档为准）；
- 已落地 patch 的后像漂移**不算未落地**，不触发挂起；README 漂移与 worktree 残留等异常记录在 `attentionReasons`、`health` 与关闭清单中，不单独成队列。

## 2. 挂起保全与自动归档原则

单个 Run 的 `keepOpen=true` 表示用户选择了常驻。内核跳过下述两种超时处理，保留原队列和补丁提示。取消常驻后从本次更新重新计时。手动归档会清除常驻设置。需要开关常驻或补记验收条件时，使用：

```text
dashbear run update --run-id <runId> --expected-version <ver> --patch '{"keepOpen":true}' --json
```

（补验收项在 `--patch` 中使用 `appendAcceptance`。）

- **挂起自动保全**：`unlanded` Run 超阈值被标记 `suspended`（写入 `suspendedAt`，Run 状态仍为 `active`）前，若还留着独享 worktree，内核会自动生成一份标题为「挂起前自动保全」的正式 patch 再释放 worktree，确保净变化不丢失。
- **挂起不是门禁**：更新进展、创建/应用 patch 或调用 `research_resume_run` 都会立即解除 `suspended` 标记（注意：原生 Git 提交内核不再观测，不会自动解除挂起）。看到 `suspended` 时用 `research_resume_run` 拉起并处理未落地 patch，落地后自动回到 `active`。
- **绝对不要为归档询问用户，阶段收口或切新 Run 时请主动归档**：没有未落地 patch 的 Run 满自动归档阈值后由内核自动回收，归档不需要用户确认或授权，把“是否归档”写进进展是错误用法。同时，“不问用户”绝不等于“永远不归档”——当一个阶段性里程碑已完成、路线已证伪，或长任务准备切入下一阶段（新假设/正式落地/审稿大修）时，应**主动调用 `dashbear run archive --category adopted|lessons` 收口当前 Run**，再另开新 Run 接力，避免反复续写刷新活动时间导致单个 Run 永生膨胀。

## 3. 可逆归档、拉起与无门禁迁移

- **零版本号拉起**：无论 `active`、`suspended` 还是 `archived`，一次 `research_resume_run` 即可接手，无需传版本号。
  - 已挂起 Run：立即解除挂起；
  - 已归档 Run：内核将目录移回工作区、退役归档 manifest、重建索引，并分配当前日期的新编号（避免后续工作混入久远记录）。
  - `note` 追加到进展决策，默认认领负责人但不覆盖已有负责人。引导约定：默认从活跃池复用；**仅在用户明确指定时才拉起已归档 Run**（内核本身不做硬阻断）。
  - 同一个 Run 可重复多轮「归档 → 拉起 → 再归档」，每轮独立完整。
- **归档是无门禁的纯迁移**：`dashbear run archive` 只移动目录、生成清单、清理临时内容，不做交付、不提交、不要求预读版本号。以下情况**都不会拒绝归档**：README 未完成或带 pending、`expectedVersion` 过期、目标名已存在（最多顺延 200 次）、Run 已归档、进展报告缺失、并发变化、未落地 patch 或后像漂移。所有事实如实记入返回体与 manifest（`warnings`、`readmePending`、`ignoredExpectedVersion`、`alreadyArchived`、`renamedFrom`、`unlandedPatches`、`driftedPatches`）——看到告警应补齐对应事实，不要反复重跑归档。

## 4. 并发漂移信号与核账修复

- 普通列表查询不计算基线与后像漂移；需体检单个 Run 时显式调用 `research_get_run(checkDrift=true)`。
- 四个只读治理信号（纯建议，不构成前置条件）：
  - `signals.baseDrift`：主干相对 patch 基线已漂移多少提交；
  - `signals.overlappingPaths`：与其他未归档 Run 共享的改动路径；
  - `signals.activeCallers`：近期在该课题活动的调用方数量；
  - `signals.archiveUrgency`：看到 `high` 时优先收口或处理冲突，避免多 Run 争抢同一批文件。
- **核账修复（Reconcile）**：当登记表、目录、worktree、索引或归档出现不一致时，先用只读报告定位问题，再决定是否应用修复：
  ```text
  dashbear run reconcile --topic-id <top_...> --json
  ```
  > **注意与归档的默认行为相反**：`dashbear run archive` **默认直接执行**（加 `--dry-run` 才预演）；`dashbear run reconcile` **默认仅预演**（加 `--apply` 才真正修复，跨机同步后可加 `--sync-from-disk`）。怀疑 CLI 与内核版本不一致时，运行 `dashbear doctor --json` 自检。

## 5. 跨端与多人 Git 只读同步

跨机器或多人通过 Git 同步课题仓库时：
- 内核在注册课题、启动以及读取 Run 列表时，会自动将工作区中带合法 `run.json`（及 `progress.json`、`manifest.json`、`patches/*.json`）的 Run **只读增量同步**到本机数据库，无需手工重新登记，也不会改写任何工作区文件。
- 仅同步导入且尚未在本机接手的活跃 Run，**不会被本机自动归档或挂起改盘**。
- 当你需要在本机接手推进时，直接调用 `research_resume_run` 或 `research_update_run_progress` 即可转为本机治理。

## 6. 整课题交接（Topic Handoff）与事实权威

**课题交接只在整个课题的研究责任转出时使用**，回答“整个课题当前做到哪里、下一棒由谁接”。单个 Run 跨会话或换 Agent 续做时，直接读写该 Run 唯一的 `progress.json` 与 `README.md`，不创建第二套 Run 级交接。

- **转出课题**：
  ```text
  dashbear handoff out --topic-id <top_...> --input handoff.json --json
  ```
  `handoff.json` 需提供 `summary` 与 `state`，至少涵盖：当前状态与阶段、已完成工作、关键决策、开放问题、失败路线、证据与候选产物路径、风险与下一步验收点、可选目标角色。
- **接手课题**：
  ```text
  dashbear handoff in --topic-id <top_...> --handoff-id <...> --json
  ```
  仅预览交接快照而不抢认负责人时，加 `--no-claim`。
- **权威层级**：交接只是创建时点的静态快照，**绝不是实时状态源**。当前 MCP 状态与磁盘可核验证据永远优先于历史交接；发现交接记录与实时事实冲突时，以当前事实为准并如实记录冲突。接手后按信息缺口定向核对 Topic、目标 Run、进展与证据，不要机械重跑全套查询。交接与进展均不能替代 Run 验收、patch 应用、Git 提交或归档。
