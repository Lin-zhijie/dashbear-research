// Explicit build for trusted plugins only. Never run during discovery or UI startup.
// node scripts/build-expert-catalogs.mjs --out <directory> <plugin-root> [...]
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tempDir } from "../packages/user-data/index.cjs";
import path from "node:path";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { randomUUID } from "node:crypto";
import discovery from "../shared/plugin-discovery.cjs";
import catalogs from "../desktop/lib/cli-catalog.cjs";

const { MANIFEST_FILE_NAME, validateManifest, loadDiscoveredPlugin } = discovery;
const { readCatalogJson, catalogFileHashes, catalogCommands } = catalogs;
const core = path.resolve(import.meta.dirname, "..");

function relativeFile(value) {
  if (typeof value !== "string" || !value) throw Error("缺少插件文件路径");
  const name = value.replaceAll("\\", "/").replace(/^\.\//, "");
  if (name.split("/").some(part => !part || part === "." || part === "..") || /[:*\0]/.test(name))
    throw Error("需要插件内的相对文件路径");
  return name;
}

async function source(directory) {
  const root = await realpath(directory);
  const manifest = await readCatalogJson(root, MANIFEST_FILE_NAME);
  const validation = validateManifest(manifest);
  if (!validation.ok) throw Error(validation.errors.join(" / "));
  const { id, workspaceDir, cli } = manifest;
  if (!manifest.expert || !/^[\w-]+$/.test(workspaceDir)) throw Error(id + " 缺少专家身份或有效的工作目录");
  const entry = relativeFile(manifest.entry);
  const names = [MANIFEST_FILE_NAME, entry];
  let bin;
  if (cli) {
    if (cli.executable !== "dashbear-" + id) throw Error(id + " 的 CLI 名称不匹配");
    const pkg = await readCatalogJson(root, "package.json");
    bin = relativeFile(pkg.bin?.[cli.executable]);
    const catalog = relativeFile(cli.catalog);
    catalogCommands(await readCatalogJson(root, catalog), cli.executable);
    names.push("package.json", catalog, bin);
  }
  const files = await catalogFileHashes(root, names);
  return { root, manifest, entryPath: path.join(root, entry), entryExists: true, bin, files };
}

// Called only in the short-lived registration process. Never invoke a handler or start a server.
async function listTools(descriptor) {
  const { expertOperations } = (await import("../desktop/lib/chat/internal-tools.cjs")).default;
  const { id, version } = descriptor.manifest;
  const plugin = await loadDiscoveredPlugin(descriptor, { mode: "embedded" });
  if (plugin.manifest.id !== id || plugin.manifest.version !== version || !plugin.registerExpertTools)
    throw Error(id + " 的专家入口与清单不一致");
  const workspaceRoot = process.cwd();
  const topicRoot = path.join(process.env.DASHBEAR_HOME, "topic");
  const residentRoot = path.join(topicRoot, descriptor.manifest.workspaceDir);
  const list = scope => expertOperations(plugin, descriptor, Object.freeze({
    workspaceRoot, artifactRoots: Object.freeze([]), ...scope,
  })).list();
  const basic = new Set(list({}).map(tool => tool.name));
  const direct = list({ topicRoot, residentRoot });
  let assigned = [];
  if (direct.some(tool => !basic.has(tool.name))) {
    // An older task binding is optional. A plugin may reject synthetic task IDs.
    try { assigned = list({ taskId: "sample" }).map(tool => tool.name); } catch {}
  }
  return direct.map(({ name, title, description, inputSchema }) => {
    if (inputSchema?.type !== "object") throw Error(name + " 缺少工具参数定义");
    const tool = { name, title, description: description ?? "", inputSchema };
    if (!basic.has(name)) tool.condition = assigned.includes(name)
      ? "关联课题与插件常驻目录，或已绑定任务时可见。"
      : "关联课题与插件常驻目录时可见。";
    return tool;
  });
}

async function collect({ root, manifest, bin, files }) {
  const home = await mkdtemp(path.join(tempDir(), "dashbear-expert-"));
  try {
    const { id, version, workspaceDir, cli } = manifest;
    const cwd = path.join(home, "session");
    const topic = path.join(home, "topic");
    const resident = path.join(topic, workspaceDir);
    await mkdir(cwd);
    await mkdir(resident, { recursive: true });
    // Guard against accidental use of a real profile. Node permissions aren't a sandbox.
    const env = {
      SystemRoot: process.env.SystemRoot, USERPROFILE: home, HOME: home, LOCALAPPDATA: home,
      APPDATA: home, DASHBEAR_HOME: home, TMP: home, TEMP: home, TMPDIR: home,
    };
    const run = (args, reads, extra = {}) => JSON.parse(execFileSync(process.execPath, [
      "--permission", ...[root, home, ...reads].map(dir => "--allow-fs-read=" + dir),
      "--import=data:text/javascript,globalThis.fetch%3Dundefined", ...args,
    ], { cwd, env: { ...env, ...extra }, windowsHide: true, timeout: 20_000, maxBuffer: 2_097_152, encoding: "utf8" }));
    const tools = run([import.meta.filename, "--list-tools", root], [
      path.join(core, "shared"), path.join(core, "desktop/lib"), path.join(core, "packages/user-data"),
      path.join(core, "node_modules"), await realpath(path.join(core, "node_modules")),
    ]);
    let commands = [];
    if (cli) {
      const help = run([path.join(root, bin), "--help", "--json"], [], {
        DASHBEAR_EXPERT_ROOT: cwd, DASHBEAR_EXPERT_PLUGIN: id, DASHBEAR_EXPERT_TOPIC_ROOT: topic,
        DASHBEAR_EXPERT_RESIDENT_ROOT: resident, DASHBEAR_EXPERT_RUN_ROOTS: "[]", DASHBEAR_EXPERT_ARTIFACT_ROOTS: "[]",
      });
      const catalog = help.catalog ?? help;
      if (catalog.executable !== undefined && catalog.executable !== cli.executable)
        throw Error(id + " 的 CLI 帮助来自其他入口");
      commands = catalogCommands({ schemaVersion: 1, ...catalog }, cli.executable);
      if (!commands.length) throw Error(id + " 没有可用的专家命令");
    }
    if (!isDeepStrictEqual(files, await catalogFileHashes(root, Object.keys(files))))
      throw Error(id + " 在采集期间发生变化");
    return { schemaVersion: 1, pluginId: id, pluginVersion: version, tools, commands, files };
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

async function build() {
  const { values: { out }, positionals } = parseArgs({ options: { out: { type: "string" } }, allowPositionals: true });
  if (!out || !positionals.length || positionals.some(p => !p.trim()))
    throw Error("用法 node scripts/build-expert-catalogs.mjs --out <输出目录> <可信插件根目录> […]");
  const plugins = await Promise.all(positionals.map(source));
  if (new Set(plugins.map(p => p.manifest.id)).size !== plugins.length) throw Error("插件 ID 重复");
  const results = [];
  for (const plugin of plugins) {
    const catalog = await collect(plugin);
    const json = JSON.stringify(catalog, null, 2) + "\n";
    if (Buffer.byteLength(json) > 2_097_152) throw Error("专家目录超过 2 MiB");
    results.push({ catalog, json });
  }
  await mkdir(out, { recursive: true });
  for (const { catalog, json } of results) {
    const file = path.join(out, catalog.pluginId + ".json");
    const tmp = file + "." + randomUUID();
    try {
      await writeFile(tmp, json, { flag: "wx" });
      await rename(tmp, file);
    } finally {
      await rm(tmp, { force: true });
    }
    console.log(file, catalog.tools.length, "tools,", catalog.commands.length, "commands");
  }
}

if (process.permission && process.argv[2] === "--list-tools") {
  console.log(JSON.stringify(await listTools(await source(process.argv[3]))));
} else {
  await build();
}
