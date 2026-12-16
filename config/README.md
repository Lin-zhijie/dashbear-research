# 配置

| 资产 | 用途 |
|---|---|
| [kernel.example.json](kernel.example.json) | 本机配置示例。 |
| [agent-policy.md](agent-policy.md) | 第一层能力暴露：由内核注入各课题工作区根 `AGENTS.md` 受管区块的定位、完整 MCP 列表和 bootstrap 入口。 |
| [guidance/](guidance/README.md) | 第二层能力说明：面向 Agent 的对外科研设计哲学种子，首次启动时复制到版本化经验库。 |

真实配置文件应放在工作区外，并通过 `DASHBEAR_KERNEL_CONFIG` 指定。不要把真实 token 提交到 Git。

`runtime.mode=background` 默认使用独立普通用户后台监督者；`runtime.mode=windows-task` 使用 `runtime.taskName` 指定的 Windows 任务。旧配置把运行方式写在历史权限模式字段里时，管理台仍会读取并映射为任务运行方式；新配置只需写 `runtime`。运行方式只决定内核怎么启动，不表达任何写入强度：内核不安装 ACL，也不以任何方式阻止 Agent 写入文件。

配置示例包含两个独立调用方：`external-agent` 用于 Codex/Claude 等 Agent，`user-ui` 用于管理台读取 admin 快照和写入经验库。两者必须使用不同 token。
