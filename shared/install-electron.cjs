// Run in a dedicated Node process, both for setup and for staged updates.
// Resolve Electron from the target checkout, not the currently running app.
const fs = require("node:fs");
const { homeDir, tempDir } = require("../packages/user-data/index.cjs");
const path = require("node:path");

const mirror = "https://npmmirror.com/mirrors/electron/";
const sourceKeys = ["npm_config_electron_mirror", "NPM_CONFIG_ELECTRON_MIRROR", "npm_package_config_electron_mirror", "ELECTRON_MIRROR"];

function sources(env) {
  const configured = sourceKeys.map(key => env[key]).find(Boolean);
  if (!configured) return ["github", "npmmirror"];
  return configured.replace(/\/+$/, "") === mirror.slice(0, -1)
    ? ["npmmirror", "github"] : ["custom", "npmmirror"];
}

function configure(env, source) {
  // @electron/get gives npm settings precedence over ELECTRON_MIRROR.
  if (source !== "custom") {
    for (const key of Object.keys(env)) {
      if (/^(npm_(config|package_config)_)?electron_(mirror|custom_?(dir|filename|version))$/i.test(key)) delete env[key];
    }
    if (source === "npmmirror") env.ELECTRON_MIRROR = mirror;
  }
  // Always use the SHA-256 values bundled with the locked Electron package.
  for (const key of Object.keys(env)) {
    if (/^(npm_config_)?electron_use_remote_checksums$/i.test(key)) delete env[key];
  }
  if (env.HTTPS_PROXY || env.HTTP_PROXY || env.https_proxy || env.http_proxy) env.ELECTRON_GET_USE_PROXY = "1";
}

function watchDownload(temp, onStall) {
  let lastSize = 0;
  let changedAt = Date.now();
  // @electron/get writes to a temporary zip even without a TTY or Content-Length.
  const timer = setInterval(() => {
    let size = 0;
    try {
      for (const file of fs.readdirSync(temp, { recursive: true })) {
        if (file.endsWith(".zip")) size += fs.statSync(path.join(temp, file)).size;
      }
    } catch (error) {
      // Completed files can move into the cache between listing and stat.
      if (error.code !== "ENOENT") throw error;
    }
    if (size !== lastSize) {
      lastSize = size;
      changedAt = Date.now();
    } else if (Date.now() - changedAt >= 120000) {
      clearInterval(timer);
      onStall();
    }
  }, 5000);
  return timer.unref();
}

if (require.main === module) {
  configure(process.env, process.argv[2]);
  const temp = fs.mkdtempSync(path.join(tempDir(), "dashbear-electron-"));
  process.env.electron_config_cache ||= path.join(homeDir(), "cache", "electron");
  Object.assign(process.env, { TEMP: temp, TMP: temp, TMPDIR: temp });
  process.on("exit", () => {
    try { fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3 }); }
    catch { console.warn("未能清理本次 Electron 临时目录", temp); }
  });
  watchDownload(temp, () => {
    console.error("Electron 安装连续 120 秒无下载进度。");
    process.exit(1);
  });
  require(path.resolve("node_modules/electron/install.js"));
}

module.exports = { sources, configure, watchDownload };
