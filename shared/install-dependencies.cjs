const { sources } = require("./install-electron.cjs");

// better-sqlite3 13 ships Windows x64/arm64 binaries. npm may still run
// node-gyp for binding.gyp, which probes for Visual Studio before checking them.
function installArgs(existing, platform = process.platform, arch = process.arch) {
  const bundled = platform === "win32" && (arch === "x64" || arch === "arm64");
  return [
    ...(existing ? ["install", "--no-save"] : ["ci"]),
    "--include=dev",
    // esbuild uses the platform-specific optional package without postinstall.
    ...(bundled ? ["--include=optional", "--ignore-scripts", "--bin-links"] : []),
    "--prefer-offline", "--no-audit", "--no-fund",
  ];
}

// Run Electron's installer directly. Requiring electron on a cold machine
// starts a grandchild downloader that can outlive its timed-out parent.
async function prepareRuntime(runNode, report = () => {}) {
  report("验证 SQLite");
  try {
    await runNode(["-e", "new (require('better-sqlite3'))(':memory:').close()"], 30000);
  } catch (cause) {
    throw new Error("SQLite 加载失败。请检查 Node.js 版本和系统架构，关闭占用依赖的程序后重试。", { cause });
  }
  const labels = { github: "GitHub Releases", custom: "自定义源", npmmirror: "国内镜像 npmmirror" };
  const [first, fallback] = sources(process.env);
  for (const source of [first, fallback]) {
    report(source === first ? "准备 Electron，优先使用缓存，下载源为 " + labels[source]
      : "Electron 安装失败，切换到" + labels[source] + " 重试", source === fallback);
    try {
      // The installer monitors progress. No wall-clock deadline on a slow connection.
      await runNode([require.resolve("./install-electron.cjs"), source], 0);
      return;
    } catch (cause) {
      if (source === fallback) {
        throw new Error("Electron 下载或解压失败。请检查网络代理、磁盘空间及目录权限，也可指定 ELECTRON_MIRROR 后重试。", { cause });
      }
    }
  }
}

module.exports = { installArgs, prepareRuntime };
