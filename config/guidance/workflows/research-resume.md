# Playbook：接手续做与长期研究改向

> 无状态软剧本：用于接手既有 Run、跨会话续做、处理挂起断点，或在长期研究中发生路线转向时保持上下文连贯与证据可追溯。

## 1. 适用与例外

- **适用**：
  - 继续推进活跃池（`active`）或已挂起（`suspended`）的既有 Run；
  - 跨会话、换 Agent 或跨机器同步后接手同一项任务；
  - 研究方向出现根本性改向（需要收敛旧路线、保留失败教训并切入新假设）。
- **例外**：
  - 全新独立目标且活跃池无相关 Run → 直接按对应专题 Playbook 新建 Run；
  - 仅在用户明确指定时才拉起已归档（`archived`）Run，平时默认从活跃池复用；
  - 只是单次只读核查 → 不必拉起或修改 Run 状态。

## 2. 分步推进与执行约束

### 第一步：先核实时事实，再信历史快照
- **工具**：`research_list_runs(view="full")` 查队列（重点看 `unlanded` / `suspended` / `active`）；锁定目标后用 `research_get_run(checkDrift=true)` + `research_get_run_progress`；如需确认代码演进，用 `dashbear git log --json` 或原生 `git status`。
- **约束**：
  - 若存在历史交接（`dashbear handoff in` 仅用于整课题责任转移），**当前 MCP 状态与磁盘事实永远高于交接快照与旧 README**；发现冲突必须记录，不能沿用过时前提。
  - 若发现 `signals.overlappingPaths` 或 `signals.archiveUrgency === "high"`，先评估是否与其他 Run 争抢同一批文件。

### 第二步：无摩擦接手与分工声明
- **工具**：`research_resume_run(runId, note=...)` 一次拉起（零版本号；自动解除 `suspended` 并在 `decisions` 追加接手说明）；多 Agent 同 Run 协作时，先读 `progress.json` 的 `claims`，再以 `research_update_run_progress(mode="append", claims=[...])` 认领负责切片。
- **约束**：
  - **优先复用，不为了“看起来干净”重开新 Run**；
  - 若目标 Run 存在未落地 patch（`unlanded`），先用 `research_validate_patch` 判断它是否仍可应用、是否需要回退或重做，不要无视旧 patch 直接叠加冲突修改。

### 第三步：处理长期研究改向（如适用）
- **落盘位置**：
  - 改向论证与舍弃原因 → 写入 `docs/pivot-<主题>.md`（或在原 Run `README.md` 醒目更新）；
  - 被证伪或放弃的旧路线证据 → 保留在 `evidence/`，归档时归入 `lessons`（不要删掉失败记录）。
- **约束**：
  - 小幅思路调整：直接在原 Run 上推进，更新原 `README.md` 对应段落保持全文一致；
  - 目标与验收标准彻底改变：先为旧 Run 写清阶段性结论与放弃原因（归档为 `lessons` 或留在活跃池收口），再新建独立 Run 承接新方向，并在新 Run `README.md` 中链接旧 Run 结论。

### 第四步：本轮单次汇报与接续点固化
- **工具与落盘**：
  - `README.md`：本轮**只写一次**（有推翻改写的直接修订原段，增量推进在文末追加带日期/轮次的小节）；
  - `progress.json`：`research_update_run_progress` 写清本轮 `completed`、`decisions`、剩余 `nextSteps` 与 `verification`；
  - 若本轮任务仍未完结，确保未落地改动有准确 patch 保护，或在 `nextSteps` 写清下一棒精确入口，绝不为归档询问用户。

## 3. 交付前核心自查 3 问

1. **事实是否已重新核验？** 我引用的前置结论、文件状态与未落地 patch 状态，是否来自本轮实时核对，而非盲信旧聊天或旧交接快照？
2. **上下文是否前后自洽？** 如果路线或结论发生了改向，原 `README.md` 中的过时表述是否已同步修订，且旧路线的失败原因是否保留为可查证据？
3. **下一棒能否零口头解释直接接手？** 换一个没看过本轮对话的 Agent 或研究者，仅凭 `README.md` + `progress.json` 是否知道现在做到哪一步、哪些 patch 已应用/未提交、下一步具体做什么？
