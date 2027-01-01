# DashBear CLI 与 MCP 接入

## MCP 与 CLI 的分工

主干只有一个 MCP 地址 `http://127.0.0.1:37621/mcp`。15 个工具用于科研经验、课题读取、Run、进展、工作区与 patch。插件 MCP 工具按挂载情况另计。Agent 的首次入口为 `research_get_guidance(category="bootstrap")`。

启动指导的 `access.commands` 列出主干命令名。首次使用或版本变化时先运行 `dashbear --help --json` 核对用途，再用 `dashbear schema run reconcile --json` 等命令读取具体参数。MCP 工具以当前连接实际提供的清单为准。插件的启动指导单独列出其可用操作。有 `cli.help` 时请使用它给出的配套入口，全局安装可能与当前插件同号却来自不同构建。

另外 11 项操作只提供 CLI，交接拆成两个方向，共 12 条业务命令。CLI 以当前身份直接请求本机内核的命令处理器，复用业务校验、审计与实时建议。无需第二个 MCP 服务。管理台的经验编辑仅供内部使用。

在回答中引用工作台材料时，调用 MCP [research_get_topic](MCP接口/research_get_topic.md)，传 `link.type=catalog` 查询链接类型、工具页和插件对象类型。按 `linkCatalog.usage` 选择材料所属入口。具体对象用 `run`、`report` 或 `plugin`，普通文件、附件和明确的源文件编辑用 `file`。只需要整页时，选定 `linkCatalog.views` 中的页面后传 `link={type:"view",view:"tasks"}` 等参数，用返回的 `link.href` 写 Markdown 链接。链接生成由该 MCP 接口提供，CLI 命令表保持不变。

管理台从主干和已启用插件的静态目录发现命令。插件自行安装和构建，见[插件 CLI 目录规范](插件CLI.md)。

## 安装和验证

按照[手动安装说明](手动安装.md)完成安装并接入客户端，在新终端验证命令。

```text
dashbear --version
dashbear doctor --json
dashbear --help
dashbear schema run reconcile --json
```

- 单独更新命令可执行 `npm run install:cli`。
- `npm run build:cli` 单独生成可用 Node 启动的 `dist/cli/dashbear.cjs`，也可执行 `npm run dashbear -- run --help`。只打包单文件用 `npm run pack:cli`，生成当前平台的 `dist/cli/dashbear.exe` 或 `dist/cli/dashbear`。构建使用 Node SEA 和 postject，产物未签名。跨平台打包须使用版本一致、架构匹配的目标 Node，设置 `DASHBEAR_TARGET_PLATFORM=linux` 或 `win32` 以及 `DASHBEAR_TARGET_NODE` 为该二进制的路径。常规 build 会重新生成 dist，已安装命令独立保留。
- 安装到用户 `~/.local/bin`，该目录需在 shell 的 PATH。安装器不会修改 PATH。用 `npm run uninstall:cli` 卸载，安装与卸载均核对上次安装摘要，不覆盖同名用户文件。
- 沿用当前 Agent 的 `DASHBEAR_KERNEL_TOKEN`。端口不同时设置 `DASHBEAR_KERNEL_URL` 为本机内核地址，例如 `http://127.0.0.1:37621`。CLI 请求 `/cli`，doctor 核对命令目录。此检查不代表其他客户端已加载工具。
- 更新内核和 CLI 后，重启内核，客户端只注册 `/mcp` 并重新加载。桌面端也有更新时，可从托盘选择「重启 DashBear」，同时重启管理台与内核。

安装中断时请参阅[安装排查](手动安装.md#安装排查)。

## 使用命令

下列 T、R、P 和版本号均为示例。复杂输入用 UTF-8 JSON 对象，字段名见对应命令的 schema。单个长选项用 kebab-case。命令帮助中 * 表示必填。所有命令均可通过 `--json` 供脚本消费。

```text
dashbear topic create --input topic.json --json
dashbear topic update --topic-id T --expected-version 2 --input changes.json --json
dashbear run favorite --run-id R --favorite true
dashbear handoff in --topic-id T --no-claim --json
dashbear run reconcile --topic-id T --json
dashbear git show --topic-id T --commit a5a23c6 --out commit.json --json
```

`topic.json` 包含绝对路径 workspaceRoot 和稳定 idempotencyKey。上例 changes.json 可写为 `{"patch":{"title":"新标题"}}`。也可指定 `--input -` 从 stdin 读取。选项与文件字段值冲突时直接报错，布尔字段可写 `--no-claim` 或 `--claim false`。

| 内部操作标识，省略 research_ | 命令 | 注意事项 |
|---|---|---|
| create_topic / update_topic / delete_topic | topic create / update / unregister | 注销保留工作区文件，删除登记和关联元数据。版本、确认 ID 和原因仍必填。 |
| update_run / delete_run / set_run_favorite | run update / unregister / favorite | 更新元数据与进展分开。用 [patch.appendAcceptance](操作参考/research_update_run.md) 补记验收条件和来源。注销须版本、确认 ID 和原因。 |
| topic_handoff | handoff out / in | out 需要 summary 与 state，in 默认认领，预览用 --no-claim。 |
| reconcile_runs | run reconcile | 默认预演，--apply 执行，其他修复选项见 schema。 |
| reconcile_patch | patch reconcile | 已有外部落地时传 runId、patchId、evidencePath 和 reason，核对完整后像。 |
| list_commits / get_commit | git log / show | 只读历史。提交仍由原生 Git 执行。 |

用 `dashbear run --help` 看命令组，`dashbear run reconcile --help` 看选项。schema 和帮助来自构建时的主干声明，升级服务后请同步更新 CLI。服务端实际校验始终生效。

## 返回和第四层

- MCP 省略 outputSchema，输入声明和完整业务结果的服务端校验仍在。Run 列表用 view=summary，长 goal 和 nextAction 有对应的 Truncated 标记，保留分页、匹配数和全课题活动统计。以 view=full 展开，也支持 navigation、counts。
- MCP 的 create_run、resume_run、get_run、create_patch、validate_patch、apply_patch、reverse_patch 支持 detail=summary（默认）或 full。默认保留关键版本、地址、异常、当前建议、操作结果与模板。进展详情使用 get_run_progress。完整视图仍会将需要通过 CLI 调用的 allowedActions 映射到 cliActions。勿为展开信息重复执行写入。
- CLI 正常返回含 ok、command、原结构化内容及当次业务引导。模板中的占位标题须替换，命令不会自动执行。--out 将完整 JSON 写进新文件，已有文件不覆盖，stdout 保留关键 ID、版本、警告和引导。输出交付失败若带 kernelSucceeded=true，业务动作已经完成。
- 业务失败保留结构化 error，冲突引导位于 error.details.applyGuidance。CLI 的 --json 在 stdout 只输出一个对象。退出码 0 表示调用成功，仍应检查警告与 targetApplicable。2 表示参数或输入错误，3 表示未建立连接，4 表示工具拒绝或诊断未通过，5 表示回执未知或文件交付失败。超时先核对对象和证据，禁止盲重放写入。
- 验证可执行 `npm test -- tests/core-profile-cli.test.ts tests/patch-merge-relaxation.test.ts tests/mcp-compatibility.test.ts`。详细字段见 [MCP 接口](MCP接口/README.md)。
