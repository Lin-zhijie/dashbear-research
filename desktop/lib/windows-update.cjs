const path = require("node:path");
const fs = require("node:fs");
const { createHash } = require("node:crypto");
const { createRequire } = require("node:module");
const { spawn } = require("node:child_process");
const { access } = require("node:fs/promises");
const { readJson, writeJson } = require("./kernel-runtime.cjs");
const { getConfigSummary } = require("./config.cjs");
const { verify, compare } = require("./release-feed.cjs");
const managed = require("./managed-plugins.cjs");
const { ownedKernel, transition } = require("./windows-lifecycle.cjs");
const { homeDir } = require("../../packages/user-data/index.cjs");
const { updaterCache } = require("../../scripts/home/compat.cjs");

const { latestBeta, desktopBase } = require("./github-beta.cjs");
const HOUR = 3600000;
function nextCheck(prefs, now) {
  const checked = Date.parse(prefs.lastChecked);
  const scheduled = checked <= now ? checked + 6 * HOUR : 0;
  const failure = prefs.retryAt > now && prefs.retryAt <= now + 6 * HOUR ? prefs.retryAt : 0;
  return Math.max(0, (failure || scheduled) - now);
}

async function fetchFeed(channel) {
  const version = channel.githubBeta ? await latestBeta() : undefined;
  const address = version ? desktopBase(version) : channel.base;
  const response = await fetch(new URL("dashbear-win-x64.json", address), {
    cache: "no-store", signal: AbortSignal.timeout(20000),
  });
  if (!response.ok || !response.body || (!channel.preview && new URL(response.url).protocol !== "https:")) {
    throw Error("无法读取更新清单，HTTP " + response.status);
  }
  const chunks = [];
  let total = 0;
  for await (const chunk of response.body) {
    if ((total += chunk.length) > 256 * 1024) throw Error("发行清单过大。");
    chunks.push(chunk);
  }
  const envelope = JSON.parse(Buffer.concat(chunks).toString());
  if (version && verify(envelope, channel).desktop.version !== version) throw Error("测试标签与签名目录的版本不一致。");
  return envelope;
}

async function verifyInstaller(file, expected) {
  if (!file || path.extname(file).toLowerCase() !== ".exe" || (await fs.promises.stat(file)).size !== expected.size) {
    throw Error("安装包大小不符。");
  }
  const hash = createHash("sha512");
  for await (const data of fs.createReadStream(file)) hash.update(data);
  if (hash.digest("base64") !== expected.sha512) throw Error("安装包校验失败。");
}

function configureCache(updater, env = process.env) {
  // Keep the real Electron adapter and HTTP executor. Only the instance-local
  // cache parent changes. electron-updater appends the configured directory name.
  Object.defineProperty(updater.app, "baseCachePath", {
    value: path.join(homeDir(env), "cache"), configurable: true,
  });
}

async function download(updater, desktop, progress) {
  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = false;
  updater.disableWebInstaller = true;
  updater.allowDowngrade = false;
  const check = await updater.checkForUpdates();
  const info = check?.updateInfo, file = info?.files?.[0];
  if (!check?.isUpdateAvailable || info.version !== desktop.version || info.files?.length !== 1 ||
      info.packages || file.url !== desktop.file || file.sha512 !== desktop.sha512 || file.size !== desktop.size) {
    throw Error("更新元数据与已签名的版本不一致，请稍后重新检查。");
  }
  updater.on("download-progress", event => progress("正在下载 " + Math.floor(event.percent) + "%"));
  const [installer] = await updater.downloadUpdate(check.cancellationToken);
  progress("正在校验安装包");
  await verifyInstaller(installer, desktop);
  return installer;
}

// Use the same NSIS switches as quitAndInstall(true, true), but wait for spawn before exiting.
// A failed spawn can then restore the supervisor while the old desktop still owns the journal.
async function launchInstaller(file, desktop) {
  await verifyInstaller(file, desktop);
  const child = spawn(file, ["--updated", "/S", "--force-run"], {
    detached: true, stdio: "ignore", windowsHide: true, cwd: path.dirname(file),
  });
  await new Promise((resolve, reject) => { child.once("error", reject); child.once("spawn", resolve); });
  child.unref();
}

function createWindowsUpdater(root, { directory, publish, notify, quit, idle, kernel, relaunch,
  request = fetchFeed, now = Date.now, channel = require(path.join(root, "distribution/windows-channel.json")),
  current = require(path.join(root, "package.json")).version }) {
  const file = path.join(directory, "windows-updates.json");
  const lifecycle = transition(root, directory, current);
  let prefs = {}, feed, timer, started, staged, busy, notified;
  let state = { current, available: false, packaged: true, autoCheck: true, message: "", error: "" };
  const emit = patch => { state = { ...state, ...patch }; publish(state); };
  const progress = label => emit({ progress: { label } });
  const previewHint = channel.preview ? "本机预览渠道，尚未连接正式发行服务。" :
    channel.githubBeta ? "GitHub 测试版 · 更新目录已签名，安装包未作 Windows 发布者签名。" : "";
  async function refresh() {
    const latest = feed?.desktop.version;
    const available = !!latest && compare(latest, current) > 0;
    const plugin = (await managed.plan(feed, current, available ? latest : current))?.view;
    emit({ latest, available, plugin, downloadBytes: available ? feed.desktop.size : undefined,
      lastChecked: prefs.lastChecked, autoCheck: prefs.autoCheck !== false });
    return available || plugin?.action === "update";
  }
  function arm() {
    clearTimeout(timer);
    if (started === undefined || !state.autoCheck || busy || staged) return;
    const due = Math.max(started + 30000 - now(), nextCheck(prefs, now()));
    timer = setTimeout(() => { void perform("check", true); }, due);
    timer.unref?.();
  }
  async function check(automatic) {
    progress("正在检查更新");
    try {
      const envelope = await request(channel);
      feed = verify(envelope, channel);
      prefs = { autoCheck: prefs.autoCheck, envelope, lastChecked: new Date(now()).toISOString() };
      await writeJson(file, prefs);
      const changes = await refresh();
      emit({ message: changes ? "有新版本可用，请先保存工作。" : "已是最新版本。", error: "" });
      const key = JSON.stringify([state.latest, state.plugin?.latest]);
      if (changes && key !== notified && automatic) {
        notified = key;
        notify(state.available ? "DashBear v" + state.latest : state.plugin.displayName + " v" + state.plugin.latest);
      }
    } catch (error) {
      prefs.failures = Math.min(4, (prefs.failures ?? 0) + 1);
      prefs.retryAt = now() + [0, HOUR / 4, HOUR, 3 * HOUR, 6 * HOUR][prefs.failures];
      await writeJson(file, prefs);
      if (channel.preview && error.message === "fetch failed") return emit({ message: "本机预览服务未启动，随附插件仍可离线安装。" });
      throw error;
    }
  }
  async function prepare(action) {
    progress("检查运行状态");
    await idle();
    await ownedKernel(root, await getConfigSummary(), kernel());
    const desktop = action === "install" && state.available ? feed.desktop : undefined;
    if (action === "install" && !desktop) throw Error("请先检查更新。");
    const plan = await managed.plan(feed, current, desktop?.version ?? current);
    const view = plan?.view;
    const include = desktop ? state.plugin?.action === "update" : true;
    if (include && (!view || view.action === "none" || view.action !== state.plugin?.action ||
        view.current !== state.plugin.current || view.latest !== state.plugin.latest ||
        (!desktop && state.available && view.action === "update"))) throw Error("插件状态已变化，请重新检查。");
    let installer, plugin;
    if (desktop) {
      progress("核对桌面版本");
      const { NsisUpdater } = createRequire(path.join(root, "distribution/windows/package.json"))("electron-updater");
      const url = channel.githubBeta ? desktopBase(desktop.version) : channel.base;
      const updater = new NsisUpdater({ provider: "generic", url });
      configureCache(updater);
      installer = await download(updater, desktop, progress);
    }
    if (include) {
      progress("正在准备" + view.displayName + " v" + view.latest);
      plugin = await managed.stage(plan, channel);
    }
    await idle();
    staged = { desktop, installer, plugin };
    emit({ message: "已校验，准备重启。" });
    quit("windows-install");
  }
  async function perform(action, automatic = false) {
    if (busy || staged) return state;
    busy = true;
    clearTimeout(timer);
    try {
      if (action === "status") await refresh();
      else if (action === "auto-on" || action === "auto-off") {
        prefs.autoCheck = action === "auto-on";
        await writeJson(file, prefs);
        emit({ autoCheck: prefs.autoCheck });
      } else {
        emit({ error: "", message: "" });
        if (action === "check") await check(automatic);
        else if (action === "install" || action === "install-plugin") await prepare(action);
        else throw Error("未知更新操作。");
      }
    } catch (error) {
      emit({ error: error.message });
    } finally {
      busy = false;
      emit({ progress: undefined });
      arm();
    }
    return state;
  }
  return {
    snapshot: () => state, perform, wake: arm,
    cancel() { staged = undefined; emit({ message: "已取消重启，未切换安装。" }); arm(); },
    async start() {
      started = now();
      if (process.platform === "win32") {
        // NSIS writes its differential baseline to LocalAppData even on a clean
        // install. Retain that entry for the installer, without moving profiles.
        try { updaterCache(process.env, true); }
        catch (error) { console.warn("保留原更新缓存", error.message); }
        const dirs = (process.env.PATH || "").split(path.delimiter).filter(path.isAbsolute);
        void Promise.any(dirs.map(dir => access(path.join(dir, "git.exe"))))
          .catch(() => emit({ gitMissing: true }));
      }
      try {
        prefs = await readJson(file) ?? {};
        if (prefs.envelope) {
          try { feed = verify(prefs.envelope, channel); }
          catch { prefs = { autoCheck: prefs.autoCheck }; }
        }
        emit({ message: state.message || previewHint });
        await refresh();
      } catch (error) { emit({ error: error.message }); }
      arm();
    },
    async resume() {
      try {
        const message = await lifecycle.resume(kernel());
        if (message) emit({ message });
      } catch (error) { emit({ error: error.message }); }
    },
    async activate() {
      if (!staged) throw Error("没有已校验的待安装版本。");
      const { installer, desktop, plugin } = staged;
      await lifecycle.handoff(kernel(), { desktop, plugin, launch: () => installer ? launchInstaller(installer, desktop) : relaunch() });
    },
  };
}
module.exports = { createWindowsUpdater, configureCache, download, verifyInstaller, nextCheck, fetchFeed };
