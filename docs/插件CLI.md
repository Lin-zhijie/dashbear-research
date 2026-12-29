# 插件 CLI 目录 v1

一个插件拥有一个命令行入口 `dashbear-<插件 id>`。源码放在插件自己的 `src/cli/`，编译到 `dist/cli/`。插件维护自己的安装器，在用户 `~/.local/bin` 中提供命令。Windows 原生程序使用 `.exe`，依赖 Node.js 的预编译发行包也可以提供 `.cmd` 启动器。独立工作台的 `standalone.cliEntry` 继续用于启动小核。

## 安装与独立启动

通过主程序[选装发行包](手动安装.md#选装文献插件)时，主程序先核对发行清单和包摘要，再检查运行产物。插件挂载成功后才安装用户命令。遇到同名程序或用户修改过的启动器时保留原文件，并提示如何直接运行包内命令。

插件根目录的 `install.cmd` 和 `npm run setup` 都调用本包的 `node scripts/setup.mjs`。脚本以插件根目录为工作目录，负责本插件的依赖、构建、CLI 打包安装和独立启动快捷方式。成功返回 0，失败返回非零并打印原因。脚本应支持重复运行，保留已有配置和用户改过的文件。Windows 可通过 `start.cmd` 启动，跨平台用 `npm run desktop`。独立入口不依赖主干。

在根清单顶层声明 `"installer": "./scripts/setup.mjs"` 后，用户通过「安装并添加插件」选择可信目录时，管理台依次调用新插件的脚本。选择集合会处理一级子目录。所有插件的宿主入口及声明的 UI、独立入口和命令目录通过文件检查后才写入路径。若中途失败，已完成的安装会保留，修复后可重试。未声明安装脚本的预构建包只检查文件。

主平台调用安装脚本时，通过子进程的 `DASHBEAR_HOST_PACKAGES` 提供本次构建的公共包目录。使用共享组件的插件在构建阶段解析这里的包，检查名称、兼容版本与实际打包来源。不要将本机绝对路径保存到依赖清单、锁文件或运行配置。独立安装没有这个变量，使用插件随附的版本化发行包。构建后两种模式均不从主平台目录加载源码。公共包有变更时同步更新独立发行包和锁文件，并在隔离目录分别构建两次。

### 随插件交付专家

插件可在 `dashbear-plugin.json` 顶层提供下列可选声明。路径均相对于本插件根目录。发行包应包含对应的头像和默认指令文件。

```json
{
  "expert": {
    "name": "领域专家",
    "description": "用一句话说明适合委派的任务与交付物。",
    "icon": "expert.png",
    "instructions": "expert.md"
  }
}
```

角色沿用插件 ID，`core` 和 `general` 留给内置身份。建议透明 PNG 不超过 256 KiB，最大 1024 × 1024。默认指令为 UTF-8 文本。入口实例通过 SDK 的 `registerExpertTools` 和 `getExpertGuidanceSnapshot` 提供同一版本的工具和预览。按角色保存或恢复指导时，宿主向支持专家的插件传递 `expert: true`。旧的全局覆写保留给原入口。

工作台给 `ExpertWorkspaceScope` 传入私有会话目录 `workspaceRoot`、课题目录 `topicRoot` 和真实常驻目录 `residentRoot`。专家直接使用常驻资料。独立运行和普通外部接入保留原入口。

命令行可读取 `DASHBEAR_EXPERT_PLUGIN`、`DASHBEAR_EXPERT_ROOT`、`DASHBEAR_EXPERT_TOPIC_ROOT` 和 `DASHBEAR_EXPERT_RESIDENT_ROOT`。`DASHBEAR_EXPERT_RUN_ROOTS` 是本次连接可用的关联任务目录 JSON 数组。关联提供工作位置提示，CLI 的权限由客户端管理。

### 重启与文件预览

「插件管理 → 重启内核和插件」和「内核服务 → 重启」使用同一个控制入口。嵌入版跟随内核暂停和重载，后台页面在返回后恢复。独立版由用户单独启动和管理。更新源代码后先构建。桌面端也有更新时，从托盘选择「重启 DashBear」可同时重启管理台与内核。

文档使用工作区相对位置。插件可通过 `resolveWorkspaceImageUrl` 获取图片地址，通过 `host.openFile` 将其他文件交给当前课题的文件台。普通读写仍限制在插件目录。发送 `state-snapshot` 可以在同一管理台会话中恢复插件视图和草稿。

配置加载、日常扫描、查看帮助和启停插件都不触发安装。移除路径不卸载用户单独安装的命令或独立工作台。

### 声明可定位的材料

在已有 iframe 入口的 `ui.links` 中登记对象类型。例如，地图插件可以添加以下数组。

```json
[
  { "kind": "map", "label": "地图", "extensions": [".svg"] },
  { "kind": "collection", "label": "图集" }
]
```

`kind` 在插件内唯一，使用小写字母、数字和连字符，须以字母或数字开头，最多 48 字符。可选的 `extensions` 只匹配本插件 `workspaceDir` 下的文件。普通路径仅在匹配唯一时交给插件，否则交给文件台。旧版插件可继续省略整个字段。无需提供专家身份。

[research_get_topic](MCP接口/research_get_topic.md#引用工作台材料) 按运行中的目录生成对象链接。链接形式为 `dashbear://plugin/{插件 ID}/{kind}/{编码后的对象键}`。可选查询参数有 `topic`、`path`、`page`，原文件路径以课题根为基准。显式链接带稳定对象键，普通文件路径只提供路径。嵌入时由宿主核对目标和当前实例，独立运行时保留插件自己的导航。

插件在 `dashbear-plugin-bridge/v1` 的现有事件信封内处理以下事件。

| 方向 | 事件 | 载荷与行为 |
| --- | --- | --- |
| 宿主到插件 | `open-object` | 含 `requestId` 和 `kind`。显式对象有 `key`，普通路径有 `path`，可选 `page`、`anchor`。只处理最新请求，保护未保存的编辑。 |
| 插件到宿主 | `page-context` | 实际选中的材料含稳定的 `key` 和 `title`。同一篇论文翻页不改变键。 |
| 插件到宿主 | `open-object-result` | 成功返回 `{ requestId, ok: true, key }`，键与当前材料一致。失败返回 `{ requestId, ok: false, error }`。找不到对象时不要选第一项。 |
| 插件到宿主 | `open-link` | `{ href }` 转交网页或工作台地址。插件发起的跳转不携带会话来源或发送权限。 |

路由目录随启用插件的实例更新。宿主按窗口、实例及请求核对回执，超时后只允许回退到已校验的课题文件。


## 注册

在插件根目录 `dashbear-plugin.json` 顶层添加可选的 `cli` 字段。以文献插件为例。

```json
{
  "installer": "./scripts/setup.mjs",
  "cli": {
    "executable": "dashbear-literature",
    "catalog": "./dist/cli/catalog.json"
  }
}
```

## 构建

从实际命令定义生成 UTF-8 JSON 文件。类型见 `packages/plugin-sdk/src/index.ts` 的 `CliCatalog`、`CliCommand` 与 `PluginCliRegistration`。下面只演示格式，实际命令由插件实现决定。

```json
{
  "schemaVersion": 1,
  "commands": [{
    "command": "search",
    "title": "检索文献",
    "description": "按关键词检索论文",
    "flags": [
      {"name":"--query","type":"string","required":true,"description":"关键词"}
    ],
    "examples": ["dashbear-literature search --query optics --json"]
  }]
}
```

- `command` 为唯一子命令，可包含空格。示例包含完整可执行名称，优先用只读或预演操作。没有选项或示例时提供空数组。
- 命令支持 `--help` 和 `--json`。结构化回执保留实时建议、警告、错误和证据位置。迁到 CLI 的操作从 MCP 注册及 `layer1.tools` 同步移除。
- 大核按 `plugins.paths` 与启用配置查找插件。目录须在插件根目录内，最大 2 MiB。打开命令目录时只读取文件，不运行命令。目录存在仅表示可查阅，安装情况由用户终端的 `--help` 验证。
- 不同插件可使用相同子命令。页面按完整命令去重定位。停用或取消挂载后从目录消失。缺失、格式错误或路径越界只提示对应来源，其他命令可继续使用。
- 插件构建后在「命令与接口 → CLI 命令」搜索可执行名。涉及内核已加载的插件代码或第一层声明变更时，重新启动内核并重新加载客户端。
