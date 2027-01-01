# 课题 Bot 工作台

桌面维护者从这里了解如何把可切换的课题聊天接到本机宿主。上级 [Sessions.tsx](../Sessions.tsx) 管理传统终端和课题级[阅读批注](../../annotations/Annotations.tsx)，工作台只消费 [ChatBridge](../../chat-types.ts) 的结构化事件。

| 入口 | 职责 |
|---|---|
| [ChildTasks.tsx](ChildTasks.tsx) | 子任务层级、来源未确认分组和只读分页回看。 |
| [ServiceControls.tsx](ServiceControls.tsx) | 工作模式、用量窗口与原连接目标控制 |
| [Notes.tsx](Notes.tsx) | 选文定位、图片标记与可撤销的会话批注。 |
| [ChatNavigation.tsx](ChatNavigation.tsx) | 一级侧栏中的白熊入口、子会话筛选、改名和归档恢复 |
| [RoleSessions.tsx](RoleSessions.tsx) 与 [RoleActions.ts](RoleActions.ts) | 子会话创建、派工确认、逐项选择材料、会话目录与任务关联 |
| [RoleUI.tsx](../RoleUI.tsx) | 指导中心和聊天共用的身份、头像与请求失效处理 |
| [RoleSystem.tsx](../guidance/RoleSystem.tsx) | 「助手指令」按发送顺序逐项查看，角色手册只读。通过用量左边的小书进入「Bot 定制」管理共同、角色和课题偏好。 |
| [Workbench.tsx](Workbench.tsx) | 当前课题的会话摘要、选中项、配置、关联任务和正文挂载 |
| [PageWorkspace.tsx](../PageWorkspace.tsx) 与 [PageChat.tsx](../page-chat/PageChat.tsx) | 工作页面的当前材料、来源会话、讨论和收件人。与会话时间线共用正文、审批与工具活动。 |
| [Conversation.tsx](Conversation.tsx) | 仅在打开的聊天中订阅消息、处理重连和分支确认 |
| [MessageActions.tsx](MessageActions.tsx) | 消息动作、右键选区与分支确认 |
| [useHistory.ts](useHistory.ts) | 历史窗口、定位、阅读位置与实时帧合并 |
| [recentHistory.ts](recentHistory.ts) 与 [页面讨论记忆](../page-chat/memory.ts) | 在当前窗口内复用最近读过的消息，分别按课题与会话、页面与对象隔离。 |
| [ConversationFeed.tsx](../conversation/ConversationFeed.tsx) 与 [work.ts](../conversation/work.ts) | 两种聊天共同渲染消息、审批和工具详情。按会话和轮次折叠，连续同类活动成组，插话、审批和派工卡保留原位。 |
| [Timeline.tsx](Timeline.tsx) | 主聊天消息操作、附件预览、历史定位和跟随滚动 |
| [DraftTools.tsx](DraftTools.tsx) | 自动续发、插话、旧手动草稿、旁问和课题内路径、会话预览引用 |
| [DispatchWait.tsx](DispatchWait.tsx) | 内部核验期间的首条真人消息按操作号在正文显示，打断和撤回都核对原轮与版本 |
| [Composer.tsx](Composer.tsx) | 草稿、附件、切换服务确认、命令和上下文指示 |
| [ModelPicker.tsx](ModelPicker.tsx) 与 [modelChoices.ts](modelChoices.ts) | 助手预览、跨目录搜索、当前模型及推理强度选择 |
| [modelCatalog.ts](modelCatalog.ts) | 合并同一会话和配置的模型目录请求，设置变更时失效。 |
| [PermissionPicker.tsx](PermissionPicker.tsx) | 在附件加号旁切换当前 Codex 会话的权限，复用会话菜单的键盘导航与定位。 |
| [logic.ts](logic.ts) | 纯排序、帧投影、命令检索和用量换算 |
| [sessionInbox.ts](sessionInbox.ts) 和 [sessionInbox.css](sessionInbox.css) | 会话分组、发起人提示和侧栏样式 |
| [chat.css](chat.css) | 聊天正文与输入区排版 |

点击侧栏顶部的主 Bot始终打开当前课题的唯一主聊天。从「＋ 新建」可新建多位副课题 Bot，按各自的会话标识保留历史、右栏、草稿和回报。主聊天标题旁的齿轮可设置 Bot 名称与默认工具。来源、引用和回复按主聊天标识显示当前名称，旧记录保留原值。副课题 Bot 在主 Bot 下缩进。自建会话、分支和旁问按 `lastUserMessageAt` 倒序，尚未发言时取创建时间。只有用户能主动归档这些会话，派工批量操作只接受实际派工。分支可从正文回到来源。

派工的执行、排队、向 Bot 请示和出错状态在「正在推进」行内显示，完成后进「最近完成」。仅对主 Bot、副 Bot 和自建会话原位提示决策。未解决的执行请求在发起人旁提供指向原请求的入口，发起人不存在或为历史专家时由主 Bot 展示。「最近完成 → 全部」和「课题记忆」上方的「已归档」各自打开独立目录，滚动时按需显示后续条目。点击行保留当前目录、筛选和滚动位置，左上角返回主列表。归档会话只用 `readHistory` 读取消息，复用聊天的滚动和查找逻辑，关闭预览回到原会话。单独点「恢复」才恢复并选中该会话。总侧栏收起时，聊天标题栏提供新建子会话入口。点击课题页签上的待答数会直接打开对应会话，定位到待答请求。传统终端从聊天标题栏的更多操作进入。

[PaneLocation.tsx](PaneLocation.tsx) 汇集右栏可见视图的位置。新增标签和可进入的子页要登记可读位置、对象标识和可确认的锚点，并验证回退、分栏、隐藏及发送快照。插件只通过桥接报告自身位置。

文件、报告、插件和终端选文共用按课题保存的本机批注库。只有主聊天显示待发列表。「问课题 Bot」只保存选文并切回主聊天。用户核对来源、原文、评论和补充问题并确认后，Composer 才将勾选版本随普通消息提交给宿主。子会话的消息批注仍归各自草稿。

Codex 会话空闲时可从附件加号旁打开权限菜单。默认「请求批准」从只读沙箱开始，写入等操作需本人批准。「替我批准」申请工作区写入，由 Codex 自动审查额外权限请求，主机仍可能限制为只读。「完全访问」关闭 Codex 沙箱和操作审批。「只读」保留只读沙箱，不能授予一次性写入权限。切换后按会话记住选择，其他助手和传统终端沿用各自的机制。

侧栏只读取当前课题的会话摘要。切换课题时丢弃过期响应，消息订阅随正文卸载，草稿按会话独立保存。聊天身份取课题与会话 ID，审批另需有效请求 ID。恢复显示不会触发重发，关闭视图也不会主动停止科研服务。

回到已打开的会话时，先展示上次的阅读窗口，再由宿主核对消息序号。只有空闲、没有待答请求且序号一致的会话可以省去尾页传输。输入框等当前快照确认后再恢复。页面讨论独立保留最近的末页，快速切过时取消后台补读。模型菜单只复用展示目录，权限、命令和工作模式仍按需核对，点击刷新可重新探测。

从侧栏加号或主聊天的派工建议打开同一窗口。默认创建通用会话。选择身份和预览模型不会创建会话。派工时按原任务路径标注勾选的重点材料，切换身份或移除原任务会清空选择。更改当前任务保留材料来源。用户确认后打开草稿，再手动发送。回复可追加到主聊天草稿，用户核对后发送。

子会话保留私有目录，专家直接读写插件常驻目录。[RunPicker.tsx](RunPicker.tsx) 在新建会话和现有会话共用，按需查找课题内的任务。可关联零到多个任务，当前任务是默认成果目录，修改关联不复制或移动文件。修改从下一轮生效，进行中的轮次沿用原分配。角色配置由宿主按身份组装。助手指令目录直接取自宿主有序段落，不读取 SOUL.md。
