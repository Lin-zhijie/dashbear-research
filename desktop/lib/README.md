# 桌面主进程库

| 资产 | 用途 |
|---|---|
| [chat/](chat/README.md) | 本机课题 Bot、原生 CLI 协议、消息记录与 Electron 通道。 |
| [workbench.cjs](workbench.cjs) | 只向主窗口提供课题会话和本机工具操作，按需连接。 |
| [herdr.cjs](herdr.cjs) | 每课题使用命名 Herdr 服务，启动、核对和控制窗格。 |
| [workbench-transcript.cjs](workbench-transcript.cjs) | 按原生 ID 读取近期消息。Codex 缺少 ID 时交叉核对输入索引、会话元数据和可见回答，无法确定则只转译窗格。 |
| [workbench-tools.cjs](workbench-tools.cjs) | 本机命令发现、版本选择和 WinGet 管理。 |
| [workbench-providers.cjs](workbench-providers.cjs) | 供应商候选、Windows 加密、桌面端检测、共享配置确认与恢复。 |
| [config.cjs](config.cjs) | 本机配置读取、公开摘要、管理台 `user-ui` caller 安全补齐。 |
| [kernel-process.cjs](kernel-process.cjs) | 连接独立后台内核、真实状态监测、串行启动停止重启与停止意图管理。 |
| [kernel-runtime.cjs](kernel-runtime.cjs) | 每配置运行目录、持久状态、进程存活与有界认证 MCP 握手的公共约定。 |
| [agent-discovery.cjs](agent-discovery.cjs) | 通过可执行文件、桌面安装位置和专属配置发现本机客户端。 |
| [codex-cli.cjs](codex-cli.cjs) | 定位 Windows 商店版 Codex 内置 CLI 和 npm 安装的原生可执行文件。 |
| [agent-connections.cjs](agent-connections.cjs) | 按客户端选择接入方式，共用一次协议探测，变更后复查登记。 |
| [json-agent-registration.cjs](json-agent-registration.cjs) | 按客户端格式局部编辑 JSON 和 JSONC，保留注释、其他服务和手动配置。 |
| [codex-registration.cjs](codex-registration.cjs) | 分开检查 Codex 注册配置与实际连通性，通过 Codex CLI 注册与解绑。 |
| [command-runner.cjs](command-runner.cjs) | 运行短命子进程并收集输出；失败与超时通过返回值表达，不抛异常。 |
| [agent-token-env.cjs](agent-token-env.cjs) | 维护各客户端共用的 `DASHBEAR_KERNEL_TOKEN` 用户环境变量，只写入或复用，不互相清除。 |
| [dsh-registration.cjs](dsh-registration.cjs) | 读取并按标记增删 DeepSeek Harness 用户 patch 层的 MCP 条目，密钥只走环境变量表达式。 |
| [mcode-registration.cjs](mcode-registration.cjs) | 只读检查 MiniMax Code 的 MCP 登记状态并生成可粘贴配置片段（请求头内嵌当前内核 token），不写入其文件。 |
| [antigravity-registration.cjs](antigravity-registration.cjs) | 读写并解绑 Antigravity 全局 `mcp_config.json` 中的 `dashbear-research` 条目，保留其他服务器并分开报告登记、请求头与连通状态。 |
| [mcp-client.cjs](mcp-client.cjs) | 自动协商新版或旧版协议，从运行内核读取工具并执行调用。 |
| [mcp-readiness.cjs](mcp-readiness.cjs) | 独立旧版 HTTP 报文验证握手、工具发现及 bootstrap 调用，返回失败阶段与超时。 |
| [interactions.cjs](interactions.cjs) | 读取 MCP wire 与应用调用历史。 |
| [topic-agents.cjs](topic-agents.cjs) | 兼容旧 Node 调用方的共享 AGENTS 模块导出。桌面读写由内核管理端执行。 |
| [topic-readme.cjs](topic-readme.cjs) | 读取、创建和整份更新课题根目录 README.md，带路径校验与基线哈希冲突检测。 |
| [process-discovery.cjs](process-discovery.cjs) | 识别并安全接管本项目的现有内核进程。 |
| [run-documents.cjs](run-documents.cjs) | 按目录边界读取 Run 报告、课题文件与目录，提供预览与按原内容哈希校验的课题文本保存。 |
| [plugins.cjs](plugins.cjs) | 动态发现 `plugins/*/dashbear-plugin.json`、加载插件入口、解析插件前端资产路径，并按清单通用启动独立小核。 |
| [chat-smoke.cjs](chat-smoke.cjs) | 课题 Bot 桌面隔离验收的 CLI 夹具、控件操作与双尺寸截图。 |
| [smoke-capture.cjs](smoke-capture.cjs) | 桌面端烟雾验收：覆盖多课题保活、插件 iframe（方案 A）内 UI、内层 PDF iframe 与历史栈前进后退。 |
