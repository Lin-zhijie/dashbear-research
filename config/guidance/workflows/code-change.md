# Playbook：工程代码与配置正式改动交付

> 无状态软剧本：面向会产生长期工作区状态变化的代码、配置、测试、脚本与结构文档修改，保障改动可复核、可回退、真验证、不越权提交。

## 1. 适用与例外

- **适用**：
  - 功能开发、Bug 修复、代码重构、配置变更、自动化测试补齐与长期维护文档修改；
  - 需要通过 DashBear patch 体系留痕并完成真实构建/测试验证的正式交付。
- **例外**：
  - 当天极小的措辞修正、单个断言修复或参数微调 → **复用当天的 `daily` Run**，不必新建 `change` Run，也不必建独享 worktree；
  - 纯探索性原型或尚未拍板的方案设计 → 先走 `explore`（`architecture-plan` / `experiment-study`），确认采纳后再正式落地。

## 2. 分步推进与执行约束

### 第一步：复用检查、建 Run 与选定隔离方式
- **工具**：先看 `research_create_run(runType="change", workflow="code-change", acceptance=[...], deliveryKey=...)` 返回的 `reuseCandidates` 与 `backlog`；若活跃池已有匹配任务，直接 `research_resume_run` 接手。
- **隔离选择**（复杂场景补读 `gent_usage_patch_worktree`）：
  - **小范围清晰改动**：直接在正式工作区修改，完成后用 `research_create_patch(source="official-dirty")` 生成 patch；
  - **跨多文件、高风险或需干净基线验证的改动**：先用 `research_prepare_run_workspace`（需纳入未提交改动时传 `baselineMode="working"`）准备独享 worktree，改完验证后再生成 patch（生成后 worktree 自动销毁）。
- **落盘**：新建 Run 时在 `README.md` 开局简写目标、根因/方案与验证计划。

### 第二步：最小聚焦改动与 Patch 落地
- **工具**：使用原生文件编辑工具完成改动；随后走正式 patch 闭环：
  1. `research_create_patch`（多语义修改拆为多个 patch，调优轮次用 `<语义>-r<轮次>` 命名）；
  2. `research_validate_patch`（确认 `baseline` 与 `targetApplicable`，绝不手工修改 `.patch` 文件）；
  3. `research_apply_patch`（遇冲突按结构化明细当场解决，严禁模糊匹配或留下冲突标记）。
- **例外直改**：仅数据库迁移、锁文件/构建产物、大规模目录搬迁或 `tmp/` 可跳过 patch 直改，并必须在 `README.md` 写明理由。
- **微调原则**：落地后小幅调优默认叠加轻量增量 patch，或逆序 `research_reverse_patch` 后在正式工作区重出 `official-dirty` patch，**不要频繁重建 worktree**。

### 第三步：真实行为验证（文本可应用 ≠ 功能通过）
- **工具**：使用原生命令运行受影响范围的类型检查、单元测试、集成测试或构建，并留存关键输出。
- **落盘位置**：关键测试日志、压测对比或回归输出 → `evidence/`；结构化验证收据 → `research_update_run_progress(verification={ command, note }, completed=[...], evidence=[...])`。
- **约束**：
  - 绝不以“patch 应用成功”“代码肉眼看着没问题”替代实际运行验证；
  - 若因环境限制某项检查无法运行，如实记录未验证范围，绝不虚报通过。

### 第四步：收口汇报与原生 Git 提交纪律
- **落盘位置**：更新 `README.md`（删除 `<!-- dashbear-readme:pending -->`，交代根因/改动摘要、真实测试命令与结果、未覆盖边界及当前交付状态）与 `progress.json`。
- **Git 提交红线**：
  - **未经用户明确要求，绝不自行执行 `git commit` 或 `git push`**；
  - 仅在用户明确指示提交时，用原生 `git add` / `git commit` 按完整交付一次提交（说明范围，若有夹带他人未提交改动须先声明）；
  - 汇报时严格区分「patch 已应用」「Run 已归档」「已 Git 提交」，绝不混淆。

## 3. 交付前核心自查 3 问

1. **改动是否已按规范留痕且可核查？** 正式改动是否已生成并应用 patch（或属于四类明确例外并写清理由），且没有残留未处理的 worktree 或冲突？
2. **验证是否为真实运行结果？** `README.md` 与 `progress.json` 的 `verification` 中记录的编译/测试/运行结果是否真实执行过，未测边界是否诚实标明？
3. **Git 与交付状态是否准确无误？** 我是否遵守了“未获指令不自提交”的红线，并清楚告知研究者当前处于“已应用 patch 待确认”还是“已按指令提交”？
