# 脚本

本目录提供内核构建、后台运行、管理台冒烟和当前用户登录启动任务安装入口，供开发者与本机维护者使用。内核不施加任何写入阻断。

| 资产 | 用途 |
|---|---|
| [setup.mjs](setup.mjs) | 首次安装或补齐已有依赖，验证 SQLite 与 Electron，构建内核、界面、命令行和 Windows 快捷入口。 |
| [install-plugin.mjs](install-plugin.mjs) | 补装用户指定的官方插件，支持指定匹配的本地发行包。 |
| [official-plugins.mjs](official-plugins.mjs) | 处理安装选择，校验发行包和版本目录，复用工作台的安装与配置逻辑。 |
| [build-cli.mjs](build-cli.mjs) | 从主干注册定义生成离线帮助，打包命令客户端。 |
| [pack-cli.mjs](pack-cli.mjs) | 生成 Windows 或 Linux 单文件命令。 |
| [install-cli.mjs](install-cli.mjs) | 当前用户安装与按哈希核对的卸载。 |
| [clean.mjs](clean.mjs) | 构建前清理旧的 `dist` 产物。 |
| [copy-assets.mjs](copy-assets.mjs) | 把 SQL 迁移复制到编译产物。 |
| [init-local-config.mjs](init-local-config.mjs) | 在工作区外生成不覆盖现有文件的本机配置和随机 token。 |
| [smoke-build.mjs](smoke-build.mjs) | 用编译产物启动真实 MCP Server 并验证完整工具集。 |
| [desktop-smoke.mjs](desktop-smoke.mjs) | 启动 Electron 管理窗口、截图并验证内核自动运行。加 `--chat-only` 用测试消息核验单栏聊天，或加 `--restart-only` 隔离验证托盘重启前后的桌面和内核进程。 |
| [test-chat-delegation.mjs](test-chat-delegation.mjs) | 运行 `node scripts/test-chat-delegation.mjs`，用本机模拟的模型端点核对真实 Codex CLI 的派工、等待、回报和历史恢复。需 PATH 中有 Codex，已验证 0.179.0。 |
| [kernel-lifecycle-smoke.mjs](kernel-lifecycle-smoke.mjs) | 独立配置和随机端口验证管理进程退出、重复连接、显式控制、异常恢复和数据保留。 |
| [run-kernel-background.cjs](run-kernel-background.cjs) | 独立后台监督者、停止标记、子进程异常恢复和持久日志。 |
| [install-user-kernel-task.ps1](install-user-kernel-task.ps1) | 安装或移除当前用户登录启动任务。 |
| [generate-desktop-icon.ps1](generate-desktop-icon.ps1) | 生成窗口、托盘和快捷方式使用的 PNG/ICO 图标。 |
| [install-desktop-shortcut.ps1](install-desktop-shortcut.ps1) | 创建或更新 DashBear 源码版的桌面和开始菜单快捷方式，并可修复错误固定的 Electron 任务栏项。 |
| [uninstall-windows-kernel-task.ps1](uninstall-windows-kernel-task.ps1) | 仅用于清理历史安装：停止内核、注销旧计划任务、按台账移除 DENY ACL 并恢复原所有者；不提供安装或启用路径。 |
| [windows-acl-native.ps1](windows-acl-native.ps1) | 上一条清理脚本使用的恢复权限与安全描述符写入助手。 |

含中文的快捷方式脚本 `install-desktop-shortcut.ps1` 和历史清理脚本（`uninstall-windows-kernel-task.ps1`、`windows-acl-native.ps1`）使用带 BOM 的 UTF-8，确保 Windows PowerShell 5.1 能正确识别中文。历史清理脚本采用 CRLF，其余 PowerShell 脚本采用 LF。
