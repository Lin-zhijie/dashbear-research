# DashBear 科研内核能力入口

本区块由 DashBear Research Kernel 自动维护，位于课题工作区根目录的 AGENTS.md。标记之间的内容由内核覆盖，请勿手工修改；标记之外的内容由用户和 Agent 自由编辑，内核不会改动。

## 1. 定位

DashBear 是一个独立于具体 Agent、模型和聊天界面的科研能力内核。

核心主干负责课题、Run、改动引导、通用科研经验、课题交接、任务进展、patch/Git、证据和归档语义；专业能力域以独立插件形式按需挂载，各插件维护自身独立的经验入口与工作区资产目录。

本文件只负责能力发现：说明主干与已挂载插件分别是什么、有哪些 MCP 工具和 CLI 命令，以及各自的启动入口。详细工作哲学与方法论不在这里重复。

## 2. 主干启动入口（强制）

本区块出现即表示当前工作区受 DashBear 科研内核管理。**强制规则**：首次进入本课题会话，或上下文压缩导致已有 bootstrap 失效、当前上下文尚无有效 bootstrap 时，在开始任何实质工作（修改代码/配置/测试/文档、开展调研/实验/分析等）前，**必须先调用一次**：

```text
{{BOOTSTRAP_CALL}}
```

- 读取后按 `bootstrap.philosophy` 决定复用或新建 Run、按第四层 `workflowGuidance` 判断 Run 类型与 patch 方式并维护任务报告与结构化进展，不得跳过入口直接改动工作区。
- 产物与资产归属：任务过程、策略取舍、验证证据与阶段结论归当前 Run，跨 Run 复用的专业长期资产归对应插件的工作区目录（Run 只引用不复制）。
- 经验库只维护跨插件通用的科研经验；课题专属约定、规则和边界以该课题工作区根目录的 AGENTS.md 为准。
- `bootstrap.philosophy`：主干对外科研设计哲学，说明如何组织课题、Run、改动引导、任务报告与交接。
- `bootstrap.instructions`：全局输出、权限和安全边界。
- `bootstrap.entryIndex` 与 `bootstrap.categories`：按需补读的通用经验目录——查操作规范、汇报写法与交付质量读 `dashbear_usage`，查具体任务端到端推进打法读 `workflow` Playbook。

已有适用且有效的 bootstrap 时复用，不因新一轮对话或同一任务的下一步而重复读取；上下文压缩后若规则或目录已丢失，必须重新调用一次。bootstrap 不可用时明确报告，不能假装已经读取科研状态。

连接提示：如果 MCP 握手失败，先确认本机内核服务正在运行、本地连接没有被代理或防火墙拦截，然后重试；重试仍失败时明确报告，不要假装内核可用。

## 3. 主干 MCP 与 CLI

主干 MCP 共 15 项，含插件合计 {{TOTAL_TOOLS}} 个工具。唯一地址为 `/mcp`，以实时 `tools/list` 为准。

| 入口 | 工具与命令 |
|---|---|
| 主干 MCP | `research_get_guidance`、`research_list_topics`、`research_get_topic`、`research_list_runs`、`research_get_run`、`research_resume_run`、`research_create_run`、`research_get_run_progress`、`research_update_run_progress`、`research_prepare_run_workspace`、`research_release_run_workspace`、`research_create_patch`、`research_validate_patch`、`research_apply_patch`、`research_reverse_patch` |
| 主干 CLI | `dashbear topic`、`dashbear run`、`dashbear handoff`、`dashbear patch`、`dashbear git` |

用 `dashbear --help` 发现 CLI 命令，`dashbear schema run archive --json` 查看参数。bootstrap 的 `access.cli` 提供操作映射。提交仍用原生 Git。

<!-- DASHBEAR:PLUGINS -->

## 4. 扩展约定

- 新增、删除或改名核心工具时，同步本文件的核心清单；能力插件的工具清单与独立入口由内核按已启用插件自动合成渲染。
- 插件挂载由内核配置的 `plugins.paths` 决定：每条路径自身含 `dashbear-plugin.json` 时视为一个插件，否则扫描其一级子目录；路径不存在、清单非法或入口未编译只记录诊断，不阻塞内核启动。新增或移除路径后桌面侧插件清单立即刷新，内核 MCP 工具面在下一个请求即生效（插件代码与注册清单变更仍需重启内核）。
- 本文件只负责发现与入口，不复制经验正文、Run 生命周期、交接步骤或插件操作手册。
- 新的主干工作哲学写入大核 `bootstrap.philosophy`，插件领域哲学归各自插件的独立 `bootstrap`。
