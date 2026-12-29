# Run 接续、闲置清理、跨端同步与课题交接

## 1. 找到原任务

从会话关联或链接取得 Run ID 后直接读取。只知道问题时，在对应课题用 `research_list_runs(search=...)` 搜全部历史，核对目标、交付键与最新进展。有多个可能的目标时先辨明。原目标不变就沿用原目录和进展。独立交付另建 Run 并链接前一阶段。

最近活动反映新留下的工作记录。浏览、收藏、仅认领或切换排序都不会使任务排到前面。看补丁是否已应用，请查每条补丁的记录。需要检查基线和后像时用 `research_get_run(checkDrift=true)`。

## 2. 决定材料放在哪里

创建或接续先看 `cleanupPolicy`，以当前回执为准。

- `tmpCleanupEnabled` 与 `tmpIdleHours` 控制 Run 根 `tmp/`。按最近实质活动和临时内容最后写入中较晚者计时。即使已收藏或临时清理关闭，这里也只能放可重建且无人依赖的缓存、副本和试渲染。不要自行清扫 `tmp/candidate-worktree`。用完按补丁回执核对释放结果，必要时用 `research_release_run_workspace` 保全并释放。
- `cleanupEnabled` 与 `retentionDays` 控制未收藏任务的整条清理。到期可能连同报告、证据、成果、补丁和登记一起移除，已应用的修改留在课题中。单独关闭临时清理不能保护整条记录。整条移走后可在本机清理记录所示期限内恢复，单独清理的临时内容不适用。收藏保护本机的整条任务，不能替代备份。

原始输入放 `inputs/` 或课题数据目录，正式证据放 `evidence/`，交付物与检查点放 `artifacts/`。若原报告指向 `tmp/fit.csv`，先核实并保存到 `evidence/fit.csv`，再更新报告和进展引用。需要比 Run 保留更久的唯一材料直接放课题正式位置。缺失时查清原因，不推断它曾被清理。不要靠写空进展延长保留时间。

## 3. 跨端同步与目录核对

工作区镜像由内核识别并只读同步到本机数据库。旧路径中的任务按原 ID 原地续写，保留原引用和历史清单。不要手改 `run.json`、`progress.json` 或补丁登记。通过 Git 同步前，先确认写入各端已升级。

目录缺失、重复或与登记不符时，先用 `dashbear run reconcile --topic-id <top_...> --json` 预演。核对身份和实际路径，按需要用 `dashbear schema run reconcile --json` 查看修复参数。只有指定 `--apply` 才执行修复。不要凭目录名认领、移动或删除未登记材料。

## 4. 整课题交接（Topic Handoff）与事实权威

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
- **权威层级**：交接只是创建时点的静态快照，**绝不是实时状态源**。当前 MCP 状态与磁盘可核验证据永远优先于历史交接；发现交接记录与实时事实冲突时，以当前事实为准并如实记录冲突。接手后按信息缺口定向核对 Topic、目标 Run、进展与证据，不要机械重跑全套查询。交接与进展均不能替代 Run 验收、patch 应用、Git 提交。
