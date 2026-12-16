# 插件 CLI 目录 v1

一个插件拥有一个命令行入口 `dashbear-<插件 id>`。源码放在插件自己的 `src/cli/`，编译到 `dist/cli/`。安装器由插件维护，安装到用户 `~/.local/bin`，Windows 文件加 `.exe`。独立工作台的 `standalone.cliEntry` 继续用于启动小核。

## 安装与独立启动

插件根目录的 `install.cmd` 和 `npm run setup` 都调用本包的 `node scripts/setup.mjs`。脚本以插件根目录为工作目录，负责本插件的依赖、构建、CLI 打包安装和独立启动快捷方式。成功返回 0，失败返回非零并打印原因。脚本应支持重复运行，保留已有配置和用户改过的文件。Windows 可通过 `start.cmd` 启动，跨平台用 `npm run desktop`。独立入口不依赖主干。

在根清单顶层声明 `"installer": "./scripts/setup.mjs"` 后，用户通过「安装并添加插件」选择可信目录时，管理台依次调用新插件的脚本。选择集合会处理一级子目录。所有插件的宿主入口及声明的 UI、独立入口和命令目录通过文件检查后才写入路径。若中途失败，已完成的安装会保留，修复后可重试。未声明安装脚本的预构建包只检查文件。

配置加载、日常扫描、查看帮助和启停插件都不触发安装。移除路径不卸载用户单独安装的命令或独立工作台。

## 注册

在插件根目录 `dashbear-plugin.json` 顶层添加可选的 `cli` 字段。以文献台为例。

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
