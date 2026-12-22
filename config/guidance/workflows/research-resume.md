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

### 第二步：判断「继续复用」还是「收口归档 + 另开新 Run 接力」
- **工具**：确认复用时，用 `research_resume_run(runId, note=...)` 一次拉起（零版本号；自动解除 `suspended` 并在 `decisions` 追加接手说明）；多 Agent 同 Run 协作时，先读 `progress.json` 的 `claims`，再以 `research_update_run_progress(mode="append", claims=[...])` 认领负责切片。
- **对称边界（既防微任务碎化，也严防“万年巨型 Run”）**：
  - **继续复用原 Run**：同一研究目标的续做、修 bug、补对照、小幅调参、或当天零散 `daily` 小改；不为了“看起来干净”重开新 Run。
  - **必须先收口归档旧 Run，再新建独立 Run 接力**（满足任一条即触发）：
    1. **核心研究问题或技术路线发生切换**（如换了机制方向或新选题）；
    2. **工作承诺/阶段性质改变**（如探索试错 `explore` 收口，进入正式源码/投稿包交付 `change`；或首版投稿完成，进入独立审稿大修 / 新期刊版本）；
    3. **原 Run 的标题与目标已盖不住当前工作**，继续追加会让新旧结论互相打架；
    4. **旧路线已明确证伪**（归档入 `lessons`）或 **阶段里程碑已完结**（归档入 `adopted`）；
    5. **原 Run 已过重**（如返回体出现 `splitReminder`、`progressVersion` 过高、叠了过多 patch 或根目录文件堆积）。
  - **长程 `/goal` 接力范式**：一个跨越数天/多阶段的长程目标应由课题下多个小而清的 Run 串联接力（`explore 调研` → 归档 → `explore 实验` → 归档 → `change 正式实现/投稿` → 归档 → `change 审稿修订`），绝不把整个 `/goal` 塞进 1 个 Run。新 Run 开头用 2–3 句话 + 相对链接承接旧 Run，不复制文件。
  - 若复用目标 Run 且存在未落地 patch（`unlanded`），先用 `research_validate_patch` 判断它是否仍可应用、是否需要回退或重做，不要无视旧 patch 直接叠加冲突修改。

### 第三步：处理长期研究改向与保持目录整洁
- **落盘位置**：
  - 改向论证与舍弃原因 → 写入 `docs/pivot-<主题>.md`（或在原 Run `README.md` 醒目更新）；
  - 被证伪或放弃的旧路线证据 → 保留在 `evidence/`，主动执行 `dashbear run archive --run-id <id> --category lessons` 归档（无需询问用户，不要删掉失败记录）。
- **目录清洁红线**：
  - Run 根目录只放 `README.md`、元数据（`run.json` / `progress.json` / `contract.json`）与标准子目录（`docs/`、`inputs/`、`evidence/`、`artifacts/`、`patches/`、`tmp/`），**严禁在 Run 根目录平铺大量源码、日志、CSV 或 JSON**；
  - 大体积编译二进制、临时样本副本、可重建中间缓存必须放进 `tmp/`（归档时由内核自动清理）；多 Run 复用的大数据集放课题工作区常规目录，Run 只引用路径与哈希。

### 第四步：本轮单次汇报与接续点固化
- **工具与落盘**：
  - `README.md`：本轮**只写一次**（有推翻改写的直接修订原段，增量推进在文末追加带日期/轮次的小节）；
  - `progress.json`：`research_update_run_progress` 写清本轮 `completed`、`decisions`、剩余 `nextSteps` 与 `verification`；
  - 若本轮任务仍未完结，确保未落地改动有准确 patch 保护，或在 `nextSteps` 写清下一棒精确入口，绝不为归档询问用户。

## 3. 交付前核心自查 3 问

1. **事实是否已重新核验？** 我引用的前置结论、文件状态与未落地 patch 状态，是否来自本轮实时核对，而非盲信旧聊天或旧交接快照？
2. **上下文是否前后自洽？** 如果路线或结论发生了改向，原 `README.md` 中的过时表述是否已同步修订，且旧路线的失败原因是否保留为可查证据？
3. **下一棒能否零口头解释直接接手？** 换一个没看过本轮对话的 Agent 或研究者，仅凭 `README.md` + `progress.json` 是否知道现在做到哪一步、哪些 patch 已应用/未提交、下一步具体做什么？
