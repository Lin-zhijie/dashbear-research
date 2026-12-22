# 测试

| 资产 | 用途 |
|---|---|
| [official-plugins.test.ts](official-plugins.test.ts) | 隔离配置与本地发行包测试，覆盖选装、版本校验、路径冲突和重复安装。 |
| [desktop-chat-ui.test.ts](desktop-chat-ui.test.ts) | 会话排序、回复分段与复制、消息增量投影、审批失效、命令与上下文占用。 |
| [desktop-chat-service.test.ts](desktop-chat-service.test.ts) | 服务模式、限额恢复、原连接子任务与审批。 |
| [desktop-chat-queue.test.ts](desktop-chat-queue.test.ts) | 自动续发、插话回执、审批、重开与旁问隔离。 |
| [desktop-chat.test.ts](desktop-chat.test.ts) | 结构化会话的分支与回退、投递回滚、持久化、审批、快照、附件、CLI 方言与接续。 |
| [README.md](README.md) | 测试入口索引。 |
| [core-profile-cli.test.ts](core-profile-cli.test.ts) | 三种目录、实际 CLI 调用、归档恢复版本与即时回执。 |
| [helpers.ts](helpers.ts) | 临时数据库、真实 Streamable HTTP 服务和 MCP 客户端。 |
| [mcp-compatibility.test.ts](mcp-compatibility.test.ts) | 独立旧版握手、多版本工具发现与调用、未知版本协商、新版与自动回退、权限边界及真实连通探测。 |
| [topic-service.test.ts](topic-service.test.ts) | 领域与应用服务测试。 |
| [jsonl-retention.test.ts](jsonl-retention.test.ts) | JSONL 追加、保留窗口、跨实例串行、失败恢复和残留锁恢复测试。 |
| [topic-mcp.test.ts](topic-mcp.test.ts) | 工具发现、课题 MCP 和授权隔离测试。 |
| [research-workflow.test.ts](research-workflow.test.ts) | Run、worktree、patch、反向和归档测试。 |
| [run-delete.test.ts](run-delete.test.ts) | 删除 Run 与 patch 登记并保留任务文件的测试。 |
| [guidance-handoff.test.ts](guidance-handoff.test.ts) | bootstrap 动态目录、去重、状态过滤与课题隔离、按需读取与避免重复执行的哲学契约、边界指令、场景筛选、管理权限、Markdown 版本、四层协议索引和交接认领测试。 |
| [agent-attachments.test.ts](agent-attachments.test.ts) | 课题工作区根 AGENTS.md 第一层能力暴露：注入、保留用户内容、幂等、移除、拒绝符号链接与完整工具清单测试。 |
| [l1-sync.test.ts](l1-sync.test.ts) | L1 分段原文、分页、标记、竞争保护与模板后台同步。 |
| [topic-agents.test.ts](topic-agents.test.ts) | 课题根目录完整 AGENTS.md 的创建、覆盖、备份、字节原样保存和哈希冲突测试。 |
| [acceptance/](acceptance/README.md) | 生成用户可读验收证据的端到端脚本。 |


- [git-service-identity.test.ts](git-service-identity.test.ts)：服务与仓库身份不同时，只信任本次已授权工作目录。
- [run-governance.test.ts](run-governance.test.ts)：Run 创建无限制、daily 复用、队列摘要与对账修复测试。
- [governance-config.test.ts](governance-config.test.ts)：挂起与自动归档阈值可由 `.dashbear/governance.json` 覆盖的测试。
- [archive-gate-relaxation.test.ts](archive-gate-relaxation.test.ts)：归档不再被处置、patch 状态与交付理由阻塞的测试。
- [agent-attachment-sync.test.ts](agent-attachment-sync.test.ts)：受管区块不再注入提交约定状态小节，以及重复同步幂等的测试。
- [progress-references.test.ts](progress-references.test.ts) 覆盖冻结进展的只读现址、临时引用预警、归档和重开、来源与误链反例。
- [archive-unblocked.test.ts](archive-unblocked.test.ts)：归档不设前置门禁：覆盖报告体检、双向链接影响、目录顺延、预演与实迁一致性和正文保留。
- [archive-pure-migration.test.ts](archive-pure-migration.test.ts)：归档是纯迁移：不做交付、未落地 patch 与后像漂移如实记录、冲突不再拒绝归档的测试。
- [archive-no-commit.test.ts](archive-no-commit.test.ts)：归档与提交解绑：归档不产生任何提交，提交钩子失败也不影响归档。
- [run-queue-grading.test.ts](run-queue-grading.test.ts)：队列只由 patch 是否落地计算、待决策字段已删除、活跃池自动归档与后像漂移的测试。
- [run-suspend.test.ts](run-suspend.test.ts)：未落地满阈值挂起、活跃池与写了卡点的 Run 不挂起、挂起解除与挂起前保全 worktree 的测试。
- [run-creation-process.test.ts](run-creation-process.test.ts) 和 [run-creation-child.mjs](run-creation-child.mjs)：独立进程共库、创建失败回滚及中断后重放。
- [run-identity.test.ts](run-identity.test.ts)：创建预览、并发重放、交付隔离与只读对账。
- [run-reuse.test.ts](run-reuse.test.ts)：复用候选、归档可逆与拉起旧 Run 的测试。
- [run-workspace-default.test.ts](run-workspace-default.test.ts)：Run 默认直接在正式工作区工作、显式准备才建独享 worktree 且用完即删的测试。
- [tool-output-schema.test.ts](tool-output-schema.test.ts)：工具声明的结构化输出字段与实际返回一致性的测试。
- [optional-reason-fields.test.ts](optional-reason-fields.test.ts)：摘要与理由字段可留空的测试。
- [kernel-image-staleness.test.ts](kernel-image-staleness.test.ts)：内核镜像过期判定与停止意图清理测试。
- [plugin-discovery-and-hotplug.test.ts](plugin-discovery-and-hotplug.test.ts)：按配置路径发现插件的测试：路径自身即插件、一级子目录扫描、非法清单与未编译入口只记诊断。
- [plugin-host-and-exposure.test.ts](plugin-host-and-exposure.test.ts)：插件启停与对称式独立四层暴露：无插件时 15 个主干工具，配置路径下假插件启用后 16 个工具且 AGENTS.md 渲染紧凑插件指引。
- [run-workflow-guidance.test.ts](run-workflow-guidance.test.ts)：`research_create_run` / `research_resume_run` 返回体 `workflowGuidance`（Run 类型判断、patch 优先、小改动免 worktree 模板）。
- [run-status-simplification.test.ts](run-status-simplification.test.ts)：Run 二元状态简化（去除历史 `completed`/`cancelled`）、体检去噪、0019 SQLite 迁移与磁盘只读同步兼容测试。
- [run-reporting-and-documents.test.ts](run-reporting-and-documents.test.ts)：任务报告（README 化）叙事脚手架、第四层 `reportingGuidance` 双层职责与收敛条件，以及管理台 Run 文档安全读取模块测试。
