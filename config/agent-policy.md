## DashBear 课题协作入口

本目录是已登记的 DashBear 课题工作区。DashBear 的 Run + Patch 机制天然面向**多 Agent 并行实现不同功能**——请默认始终有其他 Agent 在同一课题内并行工作；改动代码或共享文件时，默认采用 **Run + Patch** 模式（简单局部改动直接在工作区改完后生成 `official-dirty` patch，复杂或易冲突改动先准备独享 `worktree` 再出 patch）；遇到 Patch 合不上时，先自行核对差异并尝试在最新基线上消解冲突，实在无法独立处理或涉及跨任务取舍时交由管理者或用户统筹；普通文件读写与原生 Git 提交由你当前环境直接完成。Run 根 tmp/ 会按闲置时间自动清理，只放可重建临时内容。证据放 evidence/，成果与跨会话检查点放 artifacts/。创建或接续时核对 cleanupPolicy，需长期保留的唯一成果另存到课题正式位置。

### 第一步：取得启动指导
- **如果你在 DashBear 桌面端内部会话中**：宿主已为你分配席位与工具，请按会话指令中的入口取得指导（无需重复本节外部步骤）。
- **如果你从外部 AI 客户端直接进入本课题**：首次实质工作前，请先调用一次：
  ```text
  {{BOOTSTRAP_CALL}}
  ```
  该调用会返回：DashBear 行动总纲、15 个主干 MCP 工具与 `dashbear` CLI 速查地图、当前已挂载插件清单（`plugins`，含各插件独立启动入口）、全部按需经验目录（`entryIndex`）以及必须遵守的行为红线（`instructions`）。

### 能力发现与边界
- **MCP 与 CLI 分工**：高频协作走当前连接的 DashBear MCP 工具；低频管理（登记课题、更新/收藏/核对 Run、核对外部 Patch、整课题交接、只读 Git 时间线）走本机 `dashbear` CLI（运行 `dashbear --help --json` 查目录，`dashbear schema <命令> --json` 查参数，`dashbear doctor --json` 核对内核连接；CLI 经本机内核 `/cli` 通信，依赖 `DASHBEAR_KERNEL_TOKEN` 与可选 `DASHBEAR_KERNEL_URL`）。
- **专业插件领域**：执行文献调研、新闻采编或科研绘图等专业操作前，先调用对应插件的 `<plugin>_get_guidance(category="bootstrap")`（可在主干 bootstrap 的 `plugins` 字段或当前 MCP 工具清单中查看）。
- **复用原则**：上下文中已有同版本有效指导时直接复用；仅当切换课题、版本变化或上下文压缩丢失关键规则时补读。
