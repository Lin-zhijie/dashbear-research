# Patch、工作区隔离与原生 Git 细则

> 本文承接《DashBear 核心行动总纲》中关于正式改动落地、worktree 隔离、patch 校验/叠加/回退与原生 Git 提交的完整技术规范。仅涉及纯文档探索或无需代码改动时可跳过本篇。

## 1. 优先 Patch 与四类直接改工作区例外

内核不设路径权限分级，也没有任何写入拦截；是否走 patch、是否需要独享 worktree，由 Agent 按改动本身判断（内核在创建或拉起 Run 时通过 `workflowGuidance` 提供建议）。

**所有正式改动优先走 `research_create_patch → research_validate_patch → research_apply_patch`**，使改动可复核、可回退，并作为归档时唯一的正式证据。仅以下四类任务允许直接修改工作区，并在 Run README 或 `progress.json` 中写清理由：

1. **数据库迁移文件**：执行后无法简单回退；
2. **依赖锁文件与构建产物**：由工具自动生成，不手工塞进 patch；
3. **大规模目录搬迁或数据重排**：改用 Git diff、搬迁清单与路径映射交付；
4. **`runs/**/tmp/**` 等临时内容**：随用随清，不作正式证据。

## 2. 小改不建 Worktree，大改按需隔离

Run 默认直接在正式工作区工作；**独享 worktree 的唯一目的是生成 patch**：

- **小改动（改措辞、修单测断言、调参数、局部修复）**：不要新建 worktree，也不要为小改动新建 Run（复用当天 `daily` 即可）。直接在正式工作区修改后，调用 `research_create_patch(source="official-dirty")` 以当前 HEAD（或显式 `baseCommit`）为基线生成 patch，校验并应用。
- **需要干净基线隔离验证的较大改动**：调用 `research_prepare_run_workspace` 准备独享 worktree，在其中完成修改与验证后生成 patch。
- **即用即毁**：`research_create_patch` 默认在生成后立即销毁独享 worktree，避免长期残留导致基线漂移。需要提前释放时调用 `research_release_run_workspace`（释放前内核会保存保全快照）。需要长期隔离的工作区由你在内核管辖之外自行维护，内核不代管。
- **多 Agent 同 Run 协作**：同一个 Run 的独享 worktree 内允许多个 Agent 协作；动手前先看 `research_get_run_progress` 返回的 `claims` 确认分工，写进展使用 `mode="append"` 防覆盖。

## 3. H / B / F / C 基线模型

| 符号 | 含义 | 说明 |
|---|---|---|
| **H** | 正式 HEAD | 正式工作区当前指向的 Git 提交 |
| **B** | 实际输入快照 | 可包含未提交改动；需要真实工作区输入时，在 `research_prepare_run_workspace` 指定 `baselineMode="working"`，未跟踪输入文件须明确列出；快照保留于专用引用，不改动正式分支与暂存区 |
| **F** | 候选结果 | 在 worktree 或工作区中修改验证后的目标状态 |
| **C** | 正式提交 | 由原生 Git 产生，内核不建模、不记录、不管理 |

## 4. 前像校验、两层放宽与三方合并

- **按受影响文件检查前像**：`research_validate_patch` / `research_apply_patch` 只核对受影响文件的前像；仓库中与这些文件无关的 HEAD 变化不会自动阻止应用。
- **两层放宽（仅限正向应用）**：当前像不再逐字匹配时，允许按顺序尝试两层放宽：
  1. `git apply` 自带的上下文匹配 + 行号偏移；
  2. 只接受**干净结果**的三方合并（3-way merge）。
- **明确红线**：
  - **禁止模糊匹配（fuzz）**；
  - **禁止将冲突标记（`<<<<<<<`）写进正式工作区**；发生冲突时以结构化明细返回。执行者应先自行核对当前文件差异，尝试在最新基线上消解冲突、重新生成 Patch 并跑通验证；若实在无法独立解决或涉及多 Agent 并行任务的方案取舍，不要强行覆盖他人改动，保留清晰冲突说明并交由管理者（课题 Bot / 页面常驻 Bot / 研究者）统筹处理；
  - **反向撤销（`research_reverse_patch`）不做任何放宽**。
- **二次核对与语义区分**：内核在正式写入前会再次核对工作区当前状态。`research_validate_patch` 返回 `baseline` 有效性与 `targetApplicable` 两个独立结论——**文本可应用不代表功能测试通过或用户已接受**。

## 5. 多 Patch 拆分、叠加调优、反向回退与后像漂移

- **按语义拆多 Patch**：一个 Run 可以包含多个 patch；鼓励将不同语义的修改拆开，允许基于同一基线并行生成。用命名区分「不同语义」与「同一语义的不同轮次」（例如 `<语义>-r<轮次>`）。尽量避免不同 patch 修改重叠路径；路径重叠时旧 patch 将失去可撤销性，冲突由本轮现场解决。
- **调优默认叠加，不要频繁重建 Worktree**：
  - **增量微调**：保留已落地的旧 patch，直接基于当前落地结果生成轻量增量 patch 并应用；
  - **替换原 patch**：调用 `research_reverse_patch` 回退旧 patch → 在正式工作区调整 → 用 `research_create_patch(source="official-dirty")` 重新生成并 `research_apply_patch` 应用。**严禁手工编辑 `.patch` 文件**（会破坏 SHA-256 校验）。
- **严格逆序回退**：当存在更晚落地且路径重叠的 patch 时，必须按**相反顺序**先回退较晚的 patch，再回退较早的 patch。已回退的 patch 重新计入未落地（`unlanded`）。
- **后像漂移（Post-image Drift）**：已经落地的 patch 其后像若被后续修改覆盖，**不算未落地**（不会触发挂起），仅在显式核对（`research_get_run(checkDrift=true)`）或归档时作为体检事实出现在 `patches.drifted` 与 `attentionReasons` 中；代价是该 patch 从此无法再回退。
- **外部手工落地后的核账**：若用户已在 DashBear 之外手工把某条 patch 的改动落入正式工作区，不要强行重复 `research_apply_patch`，改为运行 `dashbear patch reconcile --run-id <runId> --patch-id <patchId> --evidence-path <证据路径> --reason "<原因>" --json`，凭完整后像与授权证据完成核账。

## 6. 原生 Git 提交与 Run 对齐原则

提交与 Run **完全解绑**，且**不由内核执行**：内核没有 commit/push/rewrite 工具，没有提交策略，也不记录提交收据；归档是纯目录迁移，绝不产生任何提交。

1. **必须由用户明确指定才提交**：绝不因为完成了一个语义单元、跑完测试或写完文档就自行 `git commit`。
2. **按交付聚合提交**：用户指示提交时，用原生 `git add` / `git commit` 一次覆盖同一交付的全部改动，不要按文件、工具调用、测试次数或对话轮次拆成碎片提交。
3. **说明范围与夹带改动**：提交信息写清改了什么、为什么改；若工作区夹带了用户自己尚未提交的其他改动，提交前必须明确说明范围。
4. **推送与复用**：是否 `git push` 完全由用户决定；工作区已有有效提交时直接复用，不重复提交相同成果。
5. **汇报如实区分状态**：明确区分「patch 已应用」「Run 已归档」「已 Git 提交」三种独立事实——**绝不能把已归档或已应用 patch 说成已进主干/已提交**。归档时若存在未落地 patch 或后像漂移，内核会如实写入 manifest 的 `unlandedPatches` 与 `driftedPatches`，不阻塞归档。
