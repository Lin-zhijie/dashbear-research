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
| [role-tools.cjs](role-tools.cjs) | 各角色按需读取主干指导，主、副课题 Bot可提交协作建议，专家另有本域工具。 |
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
| [mcode-home.cjs](mcode-home.cjs) | 仅对内部 MiniMax Code 子进程指定独立数据目录。[登录服务](../mcode-login.cjs)由设置页发起，使用临时网页分区。登录与迁移见[管理台文档](../../../docs/管理台.md#minimax-code-独立目录)。 |
| [codex-home.cjs](codex-home.cjs) 与 [codex-login.cjs](codex-login.cjs) | 在独立目录运行 Codex，按日常配置同步偏好，通过官方 CLI 的本机管道复用登录。 |
| [rpc-adapter.cjs](rpc-adapter.cjs) | Codex app-server 与 Antigravity、DSH、OpenCode 的 ACP 协议。 |
| [codex-recovery.cjs](codex-recovery.cjs) | 在主聊天投递前核对 Codex 线程归属，优先恢复原线程，确认丢失且连接一致时才重建。 |
| [home-memory.cjs](home-memory.cjs) | 重建后从主聊天日志和同课题的只读摘要提取接续资料，尊重清空边界。 |
| [codex-permissions.cjs](codex-permissions.cjs) | 将会话选择映射到 Codex 线程和每轮请求，核对服务返回的沙箱与审批方式。 |
| [claude.cjs](claude.cjs) | Claude Agent SDK 消息、模型和授权。 |

本机历史与原生会话标识分开保存。只有当前连接仍在等待的请求可以回答。模型可见性由 CLI 与本地配置决定，目录存在不能保证调用成功。上游来源及许可见[第三方声明](../../../THIRD_PARTY_NOTICES.md)。

Codex 的线程指令和 Claude 的系统提示只接收由宿主确定的角色。可编辑的名称作为普通消息中的数据发送。ACP 在首次普通请求和压缩后补充角色。能力探测不注入角色。用户输入的 `/delegate` 按原文保存，只在发送时展开。子任务由原生工具执行，宿主根据上游事件展示进度和历史。Claude 后台任务可能在首答的前后回报，等主助手完成汇总后再放行排队消息。

## 课题记忆

从课题侧栏或设置打开「课题记忆」，也可从 AI 指导中心进入提示词页。先启用当前课题的记忆，再按需开启自动提炼或自动整理。初始三个开关均关闭。手动新增、搜索、收藏、归档、恢复与查看变更历史无需启动模型。忘记会清除该条在记忆库里的记录与关联历史，不能撤销。已发给原生线程的内容仍可能保留在历史中。

- 每条一句，最多 500 字符。手动新增的课题记录按保存日写在 `.dashbear/memory/days/YYYY-MM-DD.md`，使用 M 编号。自动提炼的 L 编号记录保存在本机，限本课题主聊天使用。收藏仅在原范围内独立保留，取消收藏也不会重新关联原会话。明确「保存到课题」后才改为 M 编号，共享给该课题的并列会话。
- [投递](memory-delivery.cjs)与旧的[线程丢失接续摘录](home-memory.cjs)分开。宿主在新上下文或压缩后第一次普通输入前带入适用范围的全部有效短句，续聊只补新增、修订和撤销编号。变更星标不会重发原句。成功后才确认，系统前缀不变。窗口不足时由原生客户端报告，宿主提示手动压缩、换窗口或精简，无隐式裁剪。冷读遇到锁等待时有提示，留待下一轮补发。
- `/clear` 取消关联的待提炼问答，清理仍绑定该会话的本机短句和历史，保留独立收藏及课题记录。对外部日文件的编辑会在管理页刷新、活跃期间后台复核或重新加载时读取。遇到冲突请刷新后核对。
- [维护策略](memory-maintenance.cjs)只统计有效普通条目。默认超过 160 条时在本机时间凌晨 3 点复核，超过 200 条立即排队。收藏不占额度，始终完整带入。无到期删除，同一版本的即时整理不会循环触发。整理略过收藏、归档和人工修订的条目。同一时刻宿主最多运行一个后台 CLI。桌面聊天宿主关闭时无常驻任务，恢复后按之前的越线记录最多补最近一次凌晨。
- 只提炼启用后主聊天新完成的普通纯文字问答。停止、失败、引用、文件、批注和派工等不纳入。约 90 秒空闲后每批至多 6 轮，单轮合计超 12000 字符或命中常见密钥特征会略过。此筛选不能保证识别全部敏感信息。提炼会发送问答和部分既有短句以减少重复，整理分范围发送普通短句。两种任务均可能使用服务商网络、登录和额度，敏感课题请仅启用手动记忆。
- [后台调用](memory-cli.cjs)在主聊天之外启动本机 Agent。提炼和整理默认共用 Agent、模型和推理强度，可为整理单独指定，手动整理也沿用此选择。改用另一提炼 Agent 或模型时，清空旧问答队列。两种任务分别限次重试，无自动切换。
- Claude Code 使用无工具单次调用，[Codex](memory-codex.cjs)校验临时线程、隔离和只读回执，[ACP](memory-acp.cjs)接入 DeepSeek Harness、Antigravity、MiniMax Code、OpenCode。各客户端需已登录且支持相应协议和参数。宿主不提供工具和审批，客户端本地规则、会话留存和托管策略仍可能生效。
- 两套[内置提示词](memory-prompts.cjs)均可预览，各有一份最多 8000 字符的本机课题补充。模型仅返回候选，宿主复核来源、版本、范围和保护条件后再[保存](memory-store.cjs)。整理期间可继续聊天、编辑或取消，已保存的变更可在历史页核对。

## 内置助手调用

启用统一目录后，Codex 内部聊天、分支和模型探测使用 `agents/codex-home`，日常终端沿用自己的配置。启动时从日常目录同步 `config.toml`、`AGENTS.md` 和 `AGENTS.override.md`，内部目录的这三个文件由工作台维护。登录由原 CLI 管理，工作台只向同一台机器上核验过的 Codex 进程传递临时登录信息。Windows 校验 OpenAI 发布者签名，其他平台识别官方 npm 安装路径。自定义模型服务继续使用自己的配置，不注入日常登录。

[内核入口](../../../src/protocol/agent-operations.ts)复用现有操作、校验、摘要和审计。工作台构建时生成主干工具定义，开发环境缺少构建产物时向内核请求同一份目录。每次执行独立向本机内核提交，凭据只在宿主读取。校验失败、连接中断与明确的业务错误分开报告。断连不清空可用操作，也不会自动重发。

支持动态工具的 Codex 新线程在创建时登记工具并使用原生回调，恢复时沿用线程绑定。旧线程和需要 MCP 的客户端通过临时适配器进入同一套分派逻辑。专家只调用当前插件注册给该角色的处理器。桌面协作仍由会话宿主处理，提交派工建议与正式派工是两次独立操作。审批只在活跃的原线程、原轮次应答。

可用 `node scripts/page-chat-smoke.cjs` 在临时工作区核验主聊天和页面的折叠、命令退出码、结果摘要、回答可见性与重载。可用 `--plugin` 加载指定插件的本机构建。
