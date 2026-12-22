import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { copyFile, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import config from "../desktop/lib/config.cjs";
import { installSelectedPlugins } from "../desktop/lib/plugin-install.cjs";
import { MANIFEST_SCHEMA_VERSION, assertInside, discoverPlugins } from "../shared/plugin-discovery.cjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const json = async file => JSON.parse(await readFile(file, "utf8"));
const same = (a, b) => path.relative(a, b) === "";
const tar = process.platform === "win32" ? path.join(process.env.SystemRoot, "system32", "tar.exe") : "tar";

export async function officialPlugins() {
  const catalog = await json(path.join(root, "distribution/official-plugins.v1.json"));
  if (catalog.schemaVersion !== 1 || !Array.isArray(catalog.plugins)) throw Error("官方插件目录格式无效。");
  const seen = new Set();
  for (const p of catalog.plugins) {
    if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(p.id ?? "") || seen.has(p.id)
      || !/^\d+\.\d+\.\d+$/.test(p.version ?? "") || !p.displayName || typeof p.source !== "string" || !p.source
      || p.manifestSchema !== MANIFEST_SCHEMA_VERSION || !/^[a-f0-9]{64}$/.test(p.sha256 ?? "")
      || (p.cliInstaller && p.cliInstaller !== "./scripts/install-cli.mjs")) {
      throw Error("官方插件条目无效或不兼容，请核对发行清单。");
    }
    seen.add(p.id);
  }
  return catalog.plugins;
}

export async function selectPlugins(args) {
  const flags = args.filter(arg => arg.startsWith("--plugins="));
  if (flags.length > 1 || args.includes("--plugins")) throw Error("请用 --plugins=插件ID 或 --plugins=none。");
  const choice = flags[0]?.slice("--plugins=".length);
  if (choice === "none") return [];
  if (choice === undefined && (!args.includes("--select-plugins") || !process.stdin.isTTY)) return [];
  const catalog = await officialPlugins();
  if (choice !== undefined) {
    return [...new Set(choice.split(","))].map(id => {
      const plugin = catalog.find(item => item.id === id);
      if (!plugin) throw Error("未收录的插件 " + id + "。可选 " + catalog.map(item => item.id).join(", "));
      return plugin;
    });
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const selected = [];
  try {
    console.log("\nDashBear 可选插件（回车跳过，保留已有配置）");
    for (const plugin of catalog) {
      const answer = await rl.question("安装并启用 " + plugin.displayName + " " + plugin.version + "？[y/N] ");
      if (/^(?:y|yes|是)$/i.test(answer.trim())) selected.push(plugin);
    }
  } finally {
    rl.close();
  }
  return selected;
}

async function digest(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

// The catalog pins the bytes even when the caller supplies an offline copy.
async function unpack(plugin, source, archive, dir) {
  if (source) {
    await copyFile(path.resolve(source), archive);
  } else if (plugin.source.startsWith("https://")) {
    const response = await fetch(plugin.source, { redirect: "error", signal: AbortSignal.timeout(120000) });
    if (!response.ok || !response.body) throw Error("插件下载失败，HTTP " + response.status);
    await pipeline(response.body, createWriteStream(archive, { flags: "wx" }));
  } else {
    if (/^[a-z]+:/i.test(plugin.source) || path.isAbsolute(plugin.source)) throw Error("仅支持相对路径或 HTTPS。");
    const file = assertInside(root, path.join(root, plugin.source));
    await copyFile(file, archive).catch(error => {
      if (error.code === "ENOENT") throw Error("未找到发行包 " + file + "。可用 --source 指定匹配的本地包。");
      throw error;
    });
  }
  if (await digest(archive) !== plugin.sha256) throw Error("插件包 SHA-256 不符，未解压或运行。");
  const options = { encoding: "utf8", windowsHide: true };
  const files = execFileSync(tar, ["-tzf", archive], options).trim().split(/\r?\n/);
  if (files.some(name => /^[/\\]|:|\\/.test(name) || name.split("/").includes(".."))) {
    throw Error("插件包中含非法路径。");
  }
  await mkdir(dir);
  execFileSync(tar, ["-xzf", archive, "-C", dir], options);
}

// Reuse an existing version only if every file is still the verified distribution.
async function fingerprint(dir) {
  const hash = createHash("sha256");
  for (const name of (await readdir(dir)).sort()) {
    const file = path.join(dir, name);
    const info = await lstat(file);
    if (info.isFile()) hash.update("F" + name + "\0" + await digest(file));
    else if (info.isDirectory()) hash.update("D" + name + "\0" + await fingerprint(file));
    else throw Error("插件包或安装目录含链接或特殊文件。");
  }
  return hash.digest("hex");
}

async function checkPackage(dir, plugin) {
  const { plugins, diagnostics } = discoverPlugins({ pluginPaths: [dir] });
  const found = plugins[0];
  const pkg = await json(path.join(dir, "package.json"));
  if (plugins.length !== 1 || !same(found.pluginDir, dir) || found.manifest.id !== plugin.id
    || found.manifest.version !== plugin.version || found.manifest.schemaVersion !== plugin.manifestSchema
    || pkg.name !== "dashbear-plugin-" + plugin.id || pkg.version !== plugin.version
    || diagnostics.some(d => d.level === "error")) {
    throw Error("插件 ID、版本或根清单与发行目录不一致。");
  }
  if (plugin.cliInstaller && !(await lstat(path.join(dir, plugin.cliInstaller))).isFile()) {
    throw Error("缺少插件 CLI 安装脚本。");
  }
}

function checkPaths(paths, id, target) {
  for (const configured of paths) {
    if (same(configured, target)) continue;
    if (same(configured, path.dirname(target))
      || discoverPlugins({ pluginPaths: [configured] }).plugins.some(p => p.manifest.id === id)) {
      throw Error("已从其他目录挂载 " + id + "，保留原挂载。请先在插件管理核对 " + configured);
    }
  }
}

function register(plugin, target) {
  return config.updatePluginRegistration((raw, current) => {
    const paths = current.paths ?? [];
    checkPaths(paths, plugin.id, target);
    for (const list of [raw.paths, raw.enabled]) {
      if (list !== undefined && (!Array.isArray(list) || list.some(item => typeof item !== "string"))) {
        throw Error("插件配置格式无效，保留原配置。");
      }
    }
    const addPath = !paths.some(item => same(item, target));
    const enable = raw.enabled !== undefined && !raw.enabled.includes(plugin.id);
    if (!addPath && !enable) return raw;
    return {
      ...raw,
      ...(addPath ? { paths: [...(raw.paths ?? []), target] } : {}),
      ...(enable ? { enabled: [...raw.enabled, plugin.id] } : {}),
    };
  });
}

async function directoryExists(dir) {
  try {
    if (!(await lstat(dir)).isDirectory()) throw Error("安装目录已被文件或链接占用 " + dir);
    return true;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

export async function installOfficial(plugin, source) {
  const store = path.resolve(config.dataDirectory(), "../plugins");
  const base = path.join(store, plugin.id);
  const target = path.join(base, plugin.version);
  const current = await config.getConfigSummary();
  checkPaths(current.plugins.paths ?? [], plugin.id, target);
  for (const dir of [store, base]) {
    if (!await directoryExists(dir)) await mkdir(dir, { recursive: true });
  }
  const temp = await mkdtemp(path.join(base, ".install-"));
  const stage = path.join(temp, "package");
  try {
    await unpack(plugin, source, path.join(temp, "package.tar.gz"), stage);
    const expected = await fingerprint(stage);
    await checkPackage(stage, plugin);
    // Official archives are prebuilt. Their embedded setup must not rewrite the package.
    await installSelectedPlugins(stage, [], ["--embedded", "--no-shortcuts"]);
    if (expected !== await fingerprint(stage)) throw Error("嵌入安装修改了发行包，取消挂载。");
    if (await directoryExists(target)) {
      if (expected !== await fingerprint(target)) throw Error("安装目录已有不同内容，未覆盖 " + target);
    } else {
      await rename(stage, target);
    }
    await register(plugin, target);
  } finally {
    await rm(temp, { recursive: true, force: true, maxRetries: 2 });
  }
  console.log(plugin.displayName + " 已登记并启用 " + target);
  if (plugin.cliInstaller) {
    try {
      const result = execFileSync(process.execPath, [path.join(target, plugin.cliInstaller)], {
        cwd: target, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], windowsHide: true,
      });
      const info = JSON.parse(result);
      console.log("CLI " + info.path + (info.hint ? "\n" + info.hint : ""));
    } catch {
      throw Error("插件已挂载，但 CLI 安装失败。修复后可重试同一命令。");
    }
  }
  console.log("若工作台已运行，请重启内核和插件，再重新连接 AI 客户端。");
}
