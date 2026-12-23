# Windows x64 本地构建与验收

本文供发行维护者使用。用户操作见[Windows 安装版](../../docs/Windows安装版.md)。所有命令从主仓根目录运行，构建脚本固定使用 `publish: "never"`，不会推送代码、上传文件或创建 Release。

## 构建

在 Windows x64 使用项目支持的 Node 版本，构建机使用 Node 24 x64、Git、npm 和 Go（本次验证为 Go 1.27.4）。Go 只用于编译安装版的命令行启动器，使用标准库。源码启动、运行安装版均无需 Go。原生 SQLite 必须与该 Node 的 ABI 一致。使用干净的构建目录，不混用正式和预览制品。

1. 在独立文献台仓执行 `npm ci`、`npm run pack:release`、`npm run test:release`。将 tar.gz 发到文献台仓库的 `v版本号` Release。工作台只保留版本化 HTTPS 下载地址和摘要。核对 `distribution/official-plugins.v1.json` 的版本、包名、SHA-256、清单协议和最低宿主版本。当前界面只展示目录第一项，试点为文献台。
2. 在主仓执行以下命令。工具依赖独立锁定，安装版不依赖目标机的 npm 或系统 Node。

~~~powershell
npm.cmd run setup:source
npm.cmd ci --prefix distribution/windows --workspaces=false --ignore-scripts
npm.cmd run pack:windows -- --preview
~~~

安装版的 CLI 和内核共用一份 Node。SQLite 只带 Windows x64 二进制文件和运行库。Vite 已编入界面的编辑器、PDF 和终端依赖只保留随附的许可及运行所需资源。保留 Electron 全部语言包。独立的 `npm.cmd run pack:cli` 仍然生成自带 Node 的单文件命令行程序。

预览仅允许回环地址，默认为 `http://127.0.0.1:37629/`。缺省用一次性 Ed25519 密钥，私钥不落盘。需要跨版本演练时，在构建两版前把 `DASHBEAR_RELEASE_KEY_FILE` 指向同一份仓外测试私钥。测试密钥与正式发行密钥分开。用独立临时目录提供下列发行文件，禁止直接托管构建工作区。

目录 `release/windows/` 中的 EXE、同名 .blockmap、`latest.yml` 和 `dashbear-win-x64.json` 组成一次发行。YAML 使用兼容的 JSON 写法。目录索引签名覆盖主程序版本、文件名、长度、SHA-512 和插件元数据。应用只信任随安装包固定的公钥。`win-unpacked` 和调试文件不属于下载目录。

## 验收

~~~powershell
npm.cmd run typecheck:ui
node node_modules/vitest/vitest.mjs run tests/desktop-windows-update.test.ts tests/desktop-app-update.test.ts tests/official-plugins.test.ts tests/bundled-topic.test.ts
& .\release\windows\win-unpacked\resources\app\runtime\node.exe distribution/windows/test-runtime.cjs
node distribution/windows/test-payload.cjs
node distribution/windows/test-launcher.cjs (Resolve-Path .\release\windows\win-unpacked\resources\app).Path
node scripts/desktop-smoke.mjs --restart-only --installed=release/windows/win-unpacked
node distribution/windows/test-feed.cjs
node distribution/windows/test-plugin-upgrade.cjs <文献台0.1.0包路径> <当前文献台包路径>
~~~

`test-payload.cjs` 校验语言包、命令行、SQLite 和界面资源。可追加一个已解出安装包内容的目录，逐文件比对其与 `win-unpacked`。`--installed` 同样可传该目录，省略时测试源码版。完整界面验收去掉 `--restart-only`，用 `DASHBEAR_DESKTOP_SMOKE_PLUGIN_PATH` 指向解开的文献台，另设 `DASHBEAR_SMOKE_DOCUMENT_KIT=1`。

运行时测试使用临时用户目录和随机回环端口。下载测试使用真实 NsisUpdater 和本机 HTTP 服务，以较低的测试版本请求实际制品，到完整文件校验为止。插件升级测试额外需要上一版试点包。正式发行前还应在干净 Windows 用户或虚拟机里完成首装、运行中升级、手动停止后升级、安装中断恢复与卸载保留数据测试，并验证签名、下载服务重定向与差分回退。

## GitHub 测试版

在 Windows 发行用户下，首次使用 `node distribution/windows/beta-key.cjs --create` 生成专用 Ed25519 密钥，按当前用户用 Windows DPAPI 加密保存在仓外 `%LOCALAPPDATA%\DashBear-Releases\`。此命令不会覆盖文件。后续在同一用户下构建，保留密钥和可恢复的用户环境。单独执行 `node distribution/windows/beta-key.cjs` 只显示公钥。

在干净检出中执行 `npm.cmd run pack:windows -- --github-beta`。由维护者手动创建主仓预发行版，标签为 `v0.1.x`，本轮主程序和各插件的首版均为 0.1.1，后续暂只递增修订号。历史 0.2.x 和 0.3.x 不参与比较。上传 EXE、blockmap、latest.yml、dashbear-win-x64.json 和校验文件，先核验再公开。安装程序无 Windows 发布者签名，签名目录与安装器哈希用于后续更新验证。客户端选择具有签名目录的最新测试标签，并验证标签和已签名版本一致。普通 push 不会触发安装版升级。

文献台发行包只在插件仓托管。初装按目录内的 GitHub 地址下载。新插件通过主仓签名目录指定版本和摘要，工作台从对应的插件标签下载并验证。安装版在升级成功后才更新受管 CLI。`test-runtime.cjs` 会使用临时目录并从公开插件地址下载；可用 `node scripts/development-smoke.cjs --online` 验证开发版插件管理页。

## 正式渠道及仅更新插件

正式构建使用 `npm.cmd run pack:windows`，先配置受控的 HTTPS 下载目录 `DASHBEAR_UPDATE_BASE`（以斜杠结尾）、仓外的 Ed25519 签名私钥文件 `DASHBEAR_RELEASE_KEY_FILE` 和 electron-builder 的 Windows 代码签名凭据。缺少签名不能生成正式版。保持 appId、发布者和发行公钥稳定。不把私钥、证书密码或仓库令牌放入配置、安装包或下载目录。

桌面、内核、CLI 变化需要递增主程序版本并构建新安装包。只有插件变化时，构建并验证新插件包，更新锁定目录，保留上次签名的 `release/windows/dashbear-win-x64.json`。使用相同发行密钥执行 `node distribution/windows/channel.cjs`（本地预览加 `--preview`，GitHub 测试版加 `--github-beta`），它先验证旧目录，沿用主程序元数据，只更新插件元数据并重签目录。核验插件仓下载后再发布新目录。不要替换同一版本号的制品。

实际发布另行授权。先放置不可变制品，核对可读性，再切换元数据，最后更新签名目录。普通 Git 提交不会触发客户端更新。新安装的桌面端只会自动检查，首次安装插件和切换版本都需用户操作。

## 发布后的清理

主仓和各插件仓分别在 GitHub Release 发布后执行 [Release retention](../../.github/workflows/release-retention.yml)。按 `published_at` 排序，相同时取发行 ID 较大的版本在前。保留最近 10 个已发布的测试版，正式版、草稿不占名额。超出的测试版连同附件删除，保留提交和标签。不可变版本不会被删除。

插件仓只清理自己的测试版。脚本核对主仓 `main`、全部版本标签中的官方插件目录和现有主程序 Release 的签名更新清单。这样旧安装包仍能安装当时指定的插件。命中引用的旧插件额外保留，可能超过 10 个。无法读全、验签失败或删除前版本状态变化时，停止清理并在 Actions 报错。轮换发行密钥时要保留旧版验签能力，并同步更新各插件所固定的工作流提交。

- 在 GitHub Actions 手动运行 Release retention 只做预演。普通推送不会触发。插件仓通过固定提交复用主仓工作流，插件令牌只对自己的发行记录有写权限。
- 通过 GitHub 网页或使用维护者凭据的 GitHub CLI 发布。若将来从另一个工作流发布，GitHub 默认的 `GITHUB_TOKEN` 不会触发新的 release 工作流，请使用可触发该事件的 GitHub App 安装令牌。见 [GitHub 的事件规则](https://docs.github.com/en/actions/concepts/security/github_token#when-github_token-triggers-workflow-runs)。
- 在完整主仓检出中运行 `node --test distribution/release-retention.test.cjs` 验证策略。执行 `node distribution/release-retention.cjs` 预演主仓，设置 `GITHUB_REPOSITORY=Lin-zhijie/dashbear-plugin-literature` 可预演文献台。
