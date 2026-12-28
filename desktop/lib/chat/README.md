# 课题聊天宿主

桌面维护者从这里追踪课题主聊天、并列会话和原生 CLI 之间的消息与请求。主窗口使用 [ChatBridge](../../renderer-src/chat-types.ts)，传统终端仍由上级工作台管理。此目录不控制科研服务或 Run 生命周期。

| 入口 | 职责 |
|---|---|
| [child-history.cjs](child-history.cjs) | 按会话、轮次与执行实例核验父级，读取分页公开事件。 |
| [notes.cjs](notes.cjs) | 核验本会话原文、图片和意见，生成普通消息中的批注段。 |
| [ipc.cjs](ipc.cjs) | 验证主窗口、课题工作区和登记标记，按需启动子进程。 |
| [worker.cjs](worker.cjs) | 接收父进程调用，处理断连和退出。 |
| [branches.cjs](branches.cjs) | 复核分支终点，生成历史前缀、上下文与回退草稿。 |
| [outbox.cjs](outbox.cjs) | 用户授权的顺序发送、暂停及轮内插话回执。 |
| [host.cjs](host.cjs) | 管理 Bot、子会话、模型目录、命令、发送和适配器路由。已确认的跨页阅读批注仅随主聊天的普通消息投递，单独存入用户消息并参与回执去重。 |
| [bot-context.cjs](bot-context.cjs) | 按来源组合指令，供分段预览与实际发送共用。区分主聊天、子会话和只读核查员，按客户端传递角色、会话标签与显式委派请求。 |
| [roles.cjs](roles.cjs) 与 [role-session.cjs](role-session.cjs) | 解析内置与插件身份、版本和本机覆写。将用户确认的派工绑定到单一子会话。 |
| [soul.cjs](soul.cjs) | 依次合并所有 Bot、角色全局和角色课题三层 SOUL.md 偏好。读取不建文件，保存核对版本。 |
| [message-format.cjs](message-format.cjs) | 组合消息、引用和附件说明。设置页用占位内容调用相同的格式化函数。 |
| [assignment.cjs](assignment.cjs) | 管理私有目录、常驻目录与多个 Run 的关联。核对实际位置，引用原件，保留旧会话文件。 |
| [role-tools.cjs](role-tools.cjs) | 各角色按需读取主干指导，主聊天和页面常驻助手可提交协作建议，专家另有本域工具。 |
| [internal-tools.cjs](internal-tools.cjs) | 主干通过本机内部接口调用，专业工具在当前插件的注册范围内直接执行。 |
| [tool-activity.cjs](tool-activity.cjs) | 将各客户端事件投影成共用的公开工具摘要，限制正文和敏感字段。 |
| [residents.cjs](residents.cjs) | 按课题和页面复用接待身份，独立执行会话不会继承该用途。 |
| [page-discussions.cjs](page-discussions.cjs) 与 [page-context.cjs](page-context.cjs) | 按对象组织讨论。用实际投递和轮次关联公开消息，区分邀请、私询、派工、队列与投递回执。 |
| [output-history.cjs](output-history.cjs) | 异步核对工作区内的文件变化，按相对路径和版本查找相关会话。 |
| [service.cjs](service.cjs) | 上游额度、模式、限额与中断分类及原生目标暂停边界。 |
| [journal.cjs](journal.cjs) | SQLite 消息、回执与附件索引，启动时清理失效请求。 |
| [playback.cjs](playback.cjs) | 识别有来源的子代理活动与内联媒体，保存本机附件。 |
| [live.cjs](live.cjs) | 活连接的增量合并、请求去重、草稿之外的轮次状态和空闲回收。 |
| [transport.cjs](transport.cjs) | 查找本机命令、启动和回收子进程、处理 JSON-RPC。 |
| [rpc-adapter.cjs](rpc-adapter.cjs) | Codex app-server 与 Antigravity、DSH、OpenCode 的 ACP 协议。 |
| [codex-recovery.cjs](codex-recovery.cjs) | 在主聊天投递前核对 Codex 线程归属，优先恢复原线程，确认丢失且连接一致时才重建。 |
| [home-memory.cjs](home-memory.cjs) | 重建后从主聊天日志和同课题的只读摘要提取接续资料，尊重清空边界。 |
| [codex-permissions.cjs](codex-permissions.cjs) | 将会话选择映射到 Codex 线程和每轮请求，核对服务返回的沙箱与审批方式。 |
| [claude.cjs](claude.cjs) | Claude Agent SDK 消息、模型和授权。 |

本机历史与原生会话标识分开保存。只有当前连接仍在等待的请求可以回答。模型可见性由 CLI 与本地配置决定，目录存在不能保证调用成功。上游来源及许可见[第三方声明](../../../THIRD_PARTY_NOTICES.md)。

Codex 的线程指令和 Claude 的系统提示只接收由宿主确定的角色。可编辑的名称作为普通消息中的数据发送。ACP 在首次普通请求和压缩后补充角色。能力探测不注入角色。用户输入的 `/delegate` 按原文保存，只在发送时展开。子任务由原生工具执行，宿主根据上游事件展示进度和历史。Claude 后台任务可能在首答的前后回报，等主助手完成汇总后再放行排队消息。

## 内置助手调用

[内核入口](../../../src/protocol/agent-operations.ts)复用现有操作、校验、摘要和审计。工作台构建时生成主干工具定义，开发环境缺少构建产物时向内核请求同一份目录。每次执行独立向本机内核提交，凭据只在宿主读取。校验失败、连接中断与明确的业务错误分开报告。断连不清空可用操作，也不会自动重发。

支持动态工具的 Codex 新线程在创建时登记工具并使用原生回调，恢复时沿用线程绑定。旧线程和需要 MCP 的客户端通过临时适配器进入同一套分派逻辑。专家只调用当前插件注册给该角色的处理器。桌面协作仍由会话宿主处理，提交派工建议与正式派工是两次独立操作。审批只在活跃的原线程、原轮次应答。

可用 `node scripts/page-chat-smoke.cjs` 在临时工作区核验主聊天和页面的折叠、命令退出码、结果摘要、回答可见性与重载。可用 `--plugin` 加载指定插件的本机构建。
