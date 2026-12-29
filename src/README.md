# 源码

| 资产 | 用途 |
|---|---|
| [server.ts](server.ts) | 启动数据库、MCP 服务和关闭流程。 |
| [config.ts](config.ts) | 配置校验、路径解析和 token 哈希。 |
| [cli/](cli/README.md) | 一次性命令行客户端。 |
| [protocol/](protocol/README.md) | MCP Server 工厂与 Node Streamable HTTP 适配。 |
| [tools/](tools/README.md) | MCP 工具 schema 与协议结果。 |
| [application/](application/README.md) | 课题、Run、改动引导、经验、交接、工作区、patch 与闲置清理用例。 |
| [domain/](domain/README.md) | 课题、Run、Patch、经验、交接、相对路径与调用方类型。 |
| [infrastructure/](infrastructure/README.md) | Git worktree、patch、文件清单和只读属性适配。 |
| [policy/](policy/README.md) | Bearer 认证和调用方身份。 |
| [audit/](audit/README.md) | 调用轨迹。 |
| [errors/](errors/README.md) | 稳定错误码。 |
| [storage/](storage/README.md) | SQLite 数据库、迁移与仓储。 |
