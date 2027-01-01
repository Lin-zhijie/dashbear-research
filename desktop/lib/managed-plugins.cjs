// The discovery paths are authoritative. A receipt alone never claims a user-selected path.
const path = require("node:path");
const { tempDir } = require("../../packages/user-data/index.cjs");
const fs = require("node:fs/promises");
const { createWriteStream } = require("node:fs");
const { pipeline } = require("node:stream/promises");
const { isDeepStrictEqual } = require("node:util");
const config = require("./config.cjs");
const { migratedAlias } = require("../../shared/dashbear-home.cjs");
const { discoverPlugins } = require("../../shared/plugin-discovery.cjs");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { readJson, writeJson } = require("./kernel-runtime.cjs");
const { pluginUrl } = require("./github-beta.cjs");
const { compare } = require("./release-feed.cjs");

const catalog = () => import("../../scripts/official-plugins.mjs");
const target = (id, version) => path.resolve(config.dataDirectory(), "../plugins", id, version);
const absolute = item => migratedAlias(path.resolve(path.dirname(config.configPath()), item.trim()));
const same = (a, b) => path.relative(a, b) === "";
const compatible = (p, version) => (!p.minHostVersion || compare(version, p.minHostVersion) >= 0)
  && (!p.maxHostVersion || compare(version, p.maxHostVersion) <= 0);

function registration(raw, id) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) ||
    [raw.paths, raw.enabled].some(list => list !== undefined &&
      (!Array.isArray(list) || list.some(item => typeof item !== "string" || !item.trim()))) ||
    (raw.managed !== undefined && (!raw.managed || typeof raw.managed !== "object" || Array.isArray(raw.managed)))) {
    throw Error("插件配置无效，请先检查插件管理。");
  }
  const paths = (raw.paths ?? []).map(absolute);
  const receipt = raw.managed?.[id];
  const found = paths.flatMap(dir => discoverPlugins({ pluginPaths: [dir] }).plugins)
    .filter(p => p.manifest.id === id);
  const current = found[0]?.manifest.version;
  if (!found.length && !paths.some(p => same(p, path.dirname(target(id, "0.0.0"))) ||
    (receipt?.version && same(p, target(id, receipt.version))))) return {};
  if (found.length !== 1 || !receipt || receipt.version !== current || !/^[a-f0-9]{64}$/.test(receipt.sha256) ||
    !/^\d+\.\d+\.\d+$/.test(current) || !same(found[0].pluginDir, target(id, current)) ||
    !paths.some(p => same(p, target(id, current)))) {
    return { current, note: "保留现有挂载。开发目录、手动安装和已移除的插件需在插件管理中处理。" };
  }
  if (raw.enabled && !raw.enabled.includes(id)) return { current, note: "已停用，跳过更新。" };
  return { current };
}

// Only locally known plugins can be installed. Network data cannot introduce a new installer.
const cliReceipt = id => path.join(config.dataDirectory(), "cli-" + id + ".json");
async function installCommand({ id, version }) {
  if (process.env.DASHBEAR_DEV_PROFILE) return "开发版保留日常命令，测试时可用插件目录内的 dist/cli/main.js。";
  const plugin = (await (await catalog()).officialPlugins()).find(item => item.id === id);
  if (!plugin?.cliInstaller) return;
  const dir = target(id, version);
  const node = process.env.DASHBEAR_NODE_EXE || (process.versions.electron ? "node" : process.execPath);
  let message;
  try {
    const { stdout } = await promisify(execFile)(node, [path.join(dir, plugin.cliInstaller)], {
      cwd: dir, windowsHide: true, timeout: 30000, encoding: "utf8",
    });
    const result = JSON.parse(stdout);
    message = result.status === "preserved" ? "保留已有命令 " + result.path : "命令行已就绪 · " + (result.hint || result.path);
  } catch {
    message = "插件已安装，未能配置命令行。可以运行 & \"" + node + "\" \"" + path.join(dir, "dist/cli/main.js") + "\" --help";
  }
  await writeJson(cliReceipt(id), { version, message }).catch(() => {});
  return message;
}

async function plan(feed, currentHost, nextHost = currentHost) {
  const [local] = await (await catalog()).officialPlugins();
  if (!local) return;
  const before = await config.readPluginRegistration();
  const { current, note } = registration(before, local.id);
  const remote = feed?.plugins.find(p => p.id === local.id);
  const host = current ? nextHost : currentHost;
  const upgrade = remote && compare(remote.version, local.version) > 0 && compatible(remote, host);
  const candidate = upgrade ? { ...local, ...remote, displayName: local.displayName, cliInstaller: local.cliInstaller } : local;
  const view = { id: local.id, displayName: local.displayName, current, latest: candidate.version, action: "none", note };
  if (current && !note) {
    const receipt = await readJson(cliReceipt(local.id)).catch(() => undefined);
    if (receipt?.version === current) view.cli = receipt.message;
  }
  if (!note && compatible(candidate, host)) {
    if (!current) view.action = "install";
    else if (compare(candidate.version, current) > 0) view.action = "update";
  }
  if (view.action === "none" && !note && remote && !compatible(remote, host)) view.note = "此插件的新版本需要其他版本的桌面端。";
  return { candidate, before, view };
}

async function stage(plan, channel) {
  const { before, view, candidate } = plan;
  if (view.action === "none") throw Error("当前插件无需安装。");
  const { stageOfficial } = await catalog();
  let temp, staged;
  try {
    let source;
    if (candidate.file && !channel?.preview) {
      // Use the trusted owner and the signed id + version, never a feed-supplied URL.
      candidate.source = pluginUrl(candidate.id, candidate.version);
    } else if (candidate.file) {
      const url = new URL(candidate.file, channel.base);
      const response = await fetch(url, { signal: AbortSignal.timeout(120000) });
      if (!response.ok || !response.body || (!channel.preview && new URL(response.url).protocol !== "https:")) {
        throw Error("插件下载失败，HTTP " + response.status);
      }
      temp = await fs.mkdtemp(path.join(tempDir(), "dashbear-plugin-"));
      source = path.join(temp, candidate.file);
      await pipeline(response.body, createWriteStream(source, { flags: "wx" }));
    }
    staged = await stageOfficial(candidate, source);
  } finally {
    if (temp) await fs.rm(temp, { recursive: true, force: true });
  }
  const { id, version, sha256 } = candidate;
  const paths = view.current ? before.paths.map(p => same(absolute(p), target(id, view.current)) ? staged.target : p)
    : [...(before.paths ?? []), staged.target];
  const after = { ...before, paths, managed: { ...before.managed, [id]: { version, sha256 } } };
  if (before.enabled && !before.enabled.includes(id)) after.enabled = [...before.enabled, id];
  return { id, version, fingerprint: staged.fingerprint, before, after };
}

async function switchRegistration(change, rollback = false) {
  const { id, version, before, after } = change;
  if (!rollback && await (await catalog()).fingerprint(target(id, version)) !== change.fingerprint) {
    throw Error("准备好的插件文件发生变化，已取消切换。");
  }
  await config.updatePluginRegistration(raw => {
    if (!isDeepStrictEqual(raw, rollback ? after : before)) throw Error("插件配置已改变，保留当前挂载。");
    if (!rollback) {
      const next = registration(after, id);
      if (registration(raw, id).note || next.current !== version || next.note) throw Error("插件来源变化，未更改挂载。");
    }
    return rollback ? before : after;
  });
}
module.exports = { plan, stage, switchRegistration, registration, installCommand };
