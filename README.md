<div align="center">

<img src="desktop/assets/dashbear.png" width="82" alt="DashBear 白熊">

# DashBear Research

**让不同的 AI 接着做同一个课题。**

[快速开始](#快速开始) · [手动安装](docs/手动安装.md) · [工作台指南](docs/管理台.md) · [接口与命令](docs/README.md) · [Apache 2.0](LICENSE) · [第三方许可](THIRD_PARTY_NOTICES.md)

</div>

DashBear 是一款本地科研工作台。它把任务报告、分析脚本、证据和待验证的问题留在项目目录里。换一个会话，或从 Codex 切到 Claude Code，都可以从上次的记录继续。

![在工作台中查看夜间温差分析的任务报告、排除清单和证据](docs/images/workbench.png)

*工作台实拍，使用虚构的观测数据。*

## 快速开始

日常使用可以安装 Windows x64 版，也可以从源码启动。需要一边工作一边试新代码时，用[独立开发模式](#独立开发模式)。

| 方式 | 首次准备 | 以后启动 | 更新 |
| --- | --- | --- | --- |
| Windows 安装版 | 从[GitHub Releases](https://github.com/Lin-zhijie/dashbear-research/releases) 下载并双击 `DashBear-Setup-版本-x64.exe` | 开始菜单或桌面的 DashBear | 自动检查发行目录，点击「更新并重启」 |
| 日常源码版 | 在仓库根目录执行 `npm run setup:source` | `npm run desktop`，Windows 也可双击 `run.cmd` | 取回新源码后重新构建，或在设置中手动检查正式标签 |
| 独立开发版 | 在另一份源码目录执行 `npm run setup:source` | `npm run desktop:dev`，Windows 可双击 `run-dev.cmd` | 使用当前目录的代码，改动后重新构建并重启开发版 |

### 通过 Windows 安装包运行

安装包内含 Electron、Node、内核和命令行工具。无需另装 Node 或 npm。使用课题版本管理和补丁功能时需要 Git for Windows。安装向导只安装主程序。

**添加文献插件**　在「插件管理 → 可安装插件」点「安装文献」。DashBear 从[文献插件 Releases](https://github.com/Lin-zhijie/dashbear-plugin-literature/releases) 下载经校验的界面、后端、专家和 CLI，完成后重启工作台。在新终端用 `dashbear-literature --help` 查看命令。已有的同名命令和手动挂载会保留。插件页会显示命令位置或挂载说明。

本轮主程序和插件从 0.1.1 开始，暂时只更新 0.1.x 系列。Windows 测试版从 GitHub 自动检查已签名的更新目录，安装包尚无 Windows 发布者签名。详见[安装版、更新渠道和数据位置](docs/Windows安装版.md)。

### 从源码运行

准备 Git、npm 和 Node.js，推荐选用 24.x（也可使用 22.12 及以上的 22.x、26.x）。首次准备需联网。若已解压源码 ZIP 或已有仓库，在含 `package.json` 的项目根目录直接执行最后两行。Windows PowerShell 提示脚本受限时用 `npm.cmd` 替代 `npm`。

~~~sh
git clone https://github.com/Lin-zhijie/dashbear-research.git
cd dashbear-research
npm run setup:source
npm run desktop
~~~

`setup:source` 在项目内准备依赖、Electron、SQLite 和构建产物，不安装全局 CLI 或快捷方式。首次打开工作台时自动准备本机配置。日常只需最后一条命令。也可以在准备完成后双击 `run.cmd`。若提示改用 `install.cmd`，只需要源码版时选择 N 并重跑 `npm run setup:source`。

`npm run dev` 仅启动内核，默认仍使用日常配置。修改代码后运行 `npm run build` 并重启，依赖发生变化时重跑 `npm run setup:source`。如果该目录已通过设置切到正式标签，工作台会沿用所选版本，调试当前分支请用独立检出目录。

Windows 的 `install.cmd` 和 Linux 的 `npm run setup` 会额外安装独立 CLI，Windows 还可创建快捷方式。详见[手动安装和选装文献插件](docs/手动安装.md)。

### 日常安装版与日常源码版之间切换

这两个入口默认共用本机内核配置、数据库和课题，同一时间选一个运行。先保存工作，在原工作台停止内核，从托盘退出管理台，再启动另一版（启动时会自动拉起内核）。只关窗口会留在托盘。已经挂载的开发插件继续使用原路径。切换前先备份重要课题与数据库，切换版本不会回退数据。

**让 AI 安装**　将下方提示词发给能操作本机终端的 AI，把最后一行改成你使用的客户端。

```text
请在这台电脑上安装 DashBear Research。
如果已有项目目录就复用，否则从 https://github.com/Lin-zhijie/dashbear-research 获取源码。
先读项目中的 docs/手动安装.md，按当前系统检查依赖，只补装缺失的组件。
完成安装、启动工作台，如需在外部 AI 中使用 DashBear，在「MCP 连接」连接目标客户端，验证服务和连接。
遇到报错按手动安装说明排查。需要我登录或重启客户端时，请说明具体操作。
目标客户端是 Codex。
```

### 独立开发模式

需要保留日常工作台时，**先在另一个目录解压或检出源码**，避免构建时改到正在运行的文件。下面的命令都在这份源码根目录执行。Windows PowerShell 可用 `npm.cmd`。

~~~sh
npm run setup:source
npm run dev:info
npm run desktop:dev
~~~

第一行只在首次准备或依赖变化时执行。第二行显示开发目录、课题目录、插件目录和内核地址，不打印令牌。以后直接执行最后一行，Windows 也可双击 `run-dev.cmd`。窗口和托盘会标明「开发版」。同一份源码重复启动会唤回已有的开发窗口，日常工作台可以一直开着。

- **数据与端口**　Windows 使用 `%LOCALAPPDATA%\DashBear-Dev\<目录标识>`，Linux 使用 `~/.local/share/DashBear-Dev/<目录标识>`。首次分配独立的本机端口和令牌。以后按源码目录的真实路径复用开发数据，移动目录会得到另一套数据。数据库、日志、示例课题、桌面缓存和停止状态与日常版分开。
- **测试课题**　在 `dev:info` 显示的 `topics` 下新建子目录，或复制测试资料进去，再在开发窗口创建课题。开发版会拒绝直接挂载外面的日常课题和指向它的目录链接。避免带入原项目的 `.dashbear`、凭据和私密资料。
- **命令行**　开发内核运行时，在另一个终端进入同一份源码，运行 `npm run dashbear:dev -- doctor --json`。全局 `dashbear` 和已接入的外部客户端仍沿用原有配置。开发版不改用户级令牌、计划任务或日常客户端登记。
- **试用文献插件**　首次启动前可运行 `npm run plugin:dev -- literature`。也可直接在开发窗口的「插件管理」点击安装。两种方式都从文献插件的 Releases 获取插件。离线准备时可给命令追加 `--source=完整路径` 指定目录中对应版本的包。已启动时，安装后重启开发版。手动调试的插件请用开发目录下 `DashBear/plugins/` 中的独立副本。这里仅运行嵌入式插件，保留日常版的挂载和独立服务。
- **更新与退出**　开发版只加载当前源码。改代码后运行 `npm run build`，在开发版托盘中选择「重启 DashBear」。关窗口会隐藏到托盘，退出管理台会保留内核。要完全停掉开发版，先停止它的内核，再退出对应的管理台；下次重新打开开发版时会自动拉起内核。

隔离范围是 DashBear 自己的运行状态。插件、第三方命令和手动打开的文件仍受当前系统用户权限控制，请使用可信的测试副本。

### 建立第一个课题

1. 首次使用时，工作台会自动发现本机已安装的 AI 命令行工具（CLI）。可从 **设置 → Agent 管理** 重新检测。登录和额度由相应服务提供。没有 CLI 也可以先打开 **全部课题 → 新建课题** 选择已有项目文件夹。
2. 点击 **AI 建课题** 说明研究目标，或在已有课题的主聊天里发送下面这句话。若希望继续用原来的外部 AI，可选 **设置 → MCP 连接**，重启外部客户端并在课题目录新建会话。

> 读取 AGENTS.md，整理项目里已有的数据、分析脚本和报告。列出有证据支持的结论和仍需验证的问题，把结果写成一份任务报告。

3. 打开课题的 **任务** 页。按最近活动或创建时间查找任务，点进去阅读报告。右侧可在「目录与大纲」和「任务列表」间切换。

以后补了新数据，可以让 AI 找到原任务继续分析。阅读不改变任务排序。Run 根 `tmp/` 默认闲置 24 小时后清理，整条任务自动清理默认关闭。收藏只保护整条任务，重要材料请放在持久位置。详见[查找与接续任务](docs/管理台.md#查找与接续任务)和[任务清理](docs/管理台.md#任务清理)。

## 一次跨会话的分析

| 谁在工作 | 可以怎么做 | 记录在哪里 |
| --- | --- | --- |
| Codex 清洗数据 | 按观测日筛选数据，记录每个排除日期及原因 | 任务报告和排除清单 |
| 你核对证据 | 对照原始表格，标出两天仪器缺测，要求修正筛选规则 | [文件页的双栏预览](docs/images/files.png)和报告 |
| Claude Code 接手 | 读取上次确认的规则，重新计算夜间温差，保留新旧结果 | 计算脚本、结果表和差异说明 |

换会话后，AI 能接续的是已经保存的工作记录。使用外部 AI 时，项目内容如何发送取决于客户端和模型服务的设置。

## 使用指南

- [接入 AI 客户端](docs/管理台.md#ai-客户端接入) · [在工作台中开会话](docs/管理台.md#会话) · [管理 AI 工具](docs/管理台.md#ai-工具管理)
- [更新与回退](docs/管理台.md#软件更新与版本发布) · [安装排查](docs/手动安装.md#安装排查)
- [命令行](docs/CLI.md) · [MCP 接口](docs/MCP接口/README.md) · [插件 SDK](packages/plugin-sdk/) · [插件接入](docs/插件CLI.md)

**问题反馈**　工作台右上角可提交问题和截图。提交后，填写的内容和所选原图会发送至 `feedback.linzhj.top` 供维护者查看。请先遮挡隐私、密钥和未公开资料。
