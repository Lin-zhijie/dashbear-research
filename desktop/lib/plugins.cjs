const { spawn } = require("node:child_process");
const { existsSync, readdirSync, statSync } = require("node:fs");
const path = require("node:path");

const discovery = require(
  path.resolve(__dirname, "..", "..", "shared", "plugin-discovery.cjs"),
);

const {
  assertInside,
  discoverPlugins,
  loadDiscoveredPlugin,
} = discovery;

const PLUGIN_UI_ERROR_NOT_FOUND = "PLUGIN_UI_NOT_FOUND";
const PLUGIN_UI_ERROR_PATH_ESCAPE = "PLUGIN_UI_PATH_ESCAPE";

function pluginUiError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

/**
 * 扫描结果缓存：按 pluginPaths（scanKey）分槽。
 * 单槽缓存会被不同调用方互相覆盖——带路径的 IPC 与不带路径的协议请求交替调用时，
 * 后者会把扫描结果换成空列表，导致插件 UI 资源 404；因此每个路径组各占一槽。
 * reloadPlugins() 会主动清空全部槽。
 */
const scanCacheByKey = new Map();
/** 已加载插件实例缓存：插件目录 -> { plugin, descriptor }（同一 id 在不同路径下不共享实例） */
const pluginInstanceCache = new Map();

function scanKey(options) {
  return JSON.stringify(options.pluginPaths ?? null);
}

/** 清单文件时间戳签名：变化说明插件被放入/移出/改写，此时必须重新扫描（热插拔）。 */
function manifestStamp(manifestPath) {
  try {
    const stat = statSync(manifestPath);
    return String(stat.mtimeMs) + ":" + String(stat.size);
  } catch {
    return "missing";
  }
}

/**
 * 轻量扫描签名：按配置路径采集插件清单指纹。
 * 路径自身含清单时取该路径，否则取它的一级子目录。
 */
function computeScanSignature(options = {}) {
  const parts = [];
  for (const target of discovery.resolvePluginPaths({ pluginPaths: options.pluginPaths })) {
    const ownManifest = path.join(target, discovery.MANIFEST_FILE_NAME);
    if (existsSync(ownManifest)) {
      parts.push(target + "@" + manifestStamp(ownManifest));
      continue;
    }
    let entries = [];
    try {
      entries = readdirSync(target, { withFileTypes: true });
    } catch {
      parts.push(target + ":#missing");
      continue;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      const manifestPath = path.join(target, entry.name, discovery.MANIFEST_FILE_NAME);
      if (!existsSync(manifestPath)) continue;
      parts.push(path.join(target, entry.name) + "@" + manifestStamp(manifestPath));
    }
  }
  return parts.join("|");
}

async function ensureScan(options = {}) {
  const key = scanKey(options);
  const signature = computeScanSignature(options);
  const cached = scanCacheByKey.get(key);
  if (cached && cached.signature === signature) {
    return cached;
  }
  const discovered = discoverPlugins(
    options.pluginPaths === undefined ? {} : { pluginPaths: options.pluginPaths },
  );
  const scan = {
    key,
    signature,
    descriptors: discovered.plugins,
    diagnostics: discovered.diagnostics,
  };
  scanCacheByKey.set(key, scan);
  // 该路径组的清单发生变化：同组内已加载的实例必须重建，避免继续使用旧清单。
  for (const descriptor of cached?.descriptors ?? []) {
    pluginInstanceCache.delete(descriptor.pluginDir);
  }
  return scan;
}

/** 重新扫描插件目录并丢弃已加载实例（热插拔/热重载入口）。 */
async function reloadPlugins(options = {}) {
  scanCacheByKey.clear();
  pluginInstanceCache.clear();
  const scan = await ensureScan(options);
  return {
    plugins: scan.descriptors.map(descriptor => ({
      pluginDir: descriptor.pluginDir,
      manifestPath: descriptor.manifestPath,
      id: descriptor.manifest.id,
      entryExists: descriptor.entryExists,
      uiDistDirExists: descriptor.uiDistDirExists,
      standaloneCliExists: descriptor.standaloneCliExists,
    })),
    diagnostics: scan.diagnostics,
  };
}

/** 读取最近一次扫描的诊断信息（坏插件只记录、不阻塞其它插件）。 */
async function getPluginDiagnostics(options = {}) {
  const scan = await ensureScan(options);
  return scan.diagnostics;
}

async function findDescriptor(pluginId, options = {}) {
  const scan = await ensureScan(options);
  return scan.descriptors.find(item => item.manifest.id === pluginId) ?? null;
}

/**
 * 加载全部已发现插件。
 * 单个插件入口加载失败只记录诊断，绝不阻塞其它插件与大核启动。
 */
async function loadAllPlugins(options = {}) {
  const scan = await ensureScan(options);
  const plugins = [];
  for (const descriptor of scan.descriptors) {
    const cached = pluginInstanceCache.get(descriptor.pluginDir);
    if (cached) {
      plugins.push(cached.plugin);
      continue;
    }
    try {
      const plugin = await loadDiscoveredPlugin(descriptor, options.pluginOptions);
      pluginInstanceCache.set(descriptor.pluginDir, { plugin, descriptor });
      plugins.push(plugin);
    } catch (error) {
      scan.diagnostics.push({
        level: "error",
        pluginDir: descriptor.pluginDir,
        message:
          "插件 " +
          descriptor.manifest.id +
          " 加载失败：" +
          (error instanceof Error ? error.message : String(error)),
      });
    }
  }
  return plugins;
}

/**
 * 启用判定：
 * - enabledIds 未显式配置（undefined）→ 启用全部已发现插件；
 * - enabledIds 是数组（含空数组）→ 严格按交集启用，残留的已切走插件 ID 自动忽略。
 */
function resolveEnabledSet(enabledIds, allIds) {
  if (!Array.isArray(enabledIds)) return new Set(allIds);
  const requested = new Set(
    enabledIds.filter(item => typeof item === "string" && item.trim().length > 0),
  );
  return new Set(allIds.filter(id => requested.has(id)));
}

/**
 * 列出插件（供桌面端渲染侧栏、概览卡与插件管理页）。
 * 清单合法但入口未编译的插件也会出现，并带上 loadError 说明。
 */
async function listPlugins(enabledIds, options = {}) {
  const scan = await ensureScan(options);
  const plugins = options.metadataOnly ? [] : await loadAllPlugins(options);
  const discoveredIds = scan.descriptors.map(item => item.manifest.id);
  const enabledSet = resolveEnabledSet(enabledIds, discoveredIds);
  const byId = new Map(plugins.map(plugin => [plugin.manifest.id, plugin]));
  const entries = [];
  for (const descriptor of scan.descriptors) {
    const plugin = byId.get(descriptor.manifest.id);
    if (options.metadataOnly) {
      entries.push({ manifest: descriptor.manifest, enabled: enabledSet.has(descriptor.manifest.id), runtime: [] });
      continue;
    }
    if (!plugin) {
      entries.push({
        manifest: descriptor.manifest,
        enabled: enabledSet.has(descriptor.manifest.id),
        runtime: [],
        loadError:
          "插件入口尚未编译或加载失败：" +
          descriptor.manifest.id +
          "（" +
          descriptor.entryPath +
          "）",
      });
      continue;
    }
    // 注册清单（dashbear-plugin.json）是 ui/standalone/overview 的唯一真值；
    // 插件运行时 manifest 优先，其余字段从注册清单补齐。
    const manifest = {
      ...descriptor.manifest,
      ...plugin.manifest,
      ui: descriptor.manifest.ui,
      workspaceDir: descriptor.manifest.workspaceDir,
      ...(descriptor.manifest.artifactWorkspace || plugin.manifest.artifactWorkspace
        ? { artifactWorkspace: descriptor.manifest.artifactWorkspace ?? plugin.manifest.artifactWorkspace }
        : {}),
    };
    entries.push({
      manifest,
      enabled: enabledSet.has(manifest.id),
      runtime: await plugin.checkRuntime(),
    });
  }
  return entries;
}

async function getPlugin(pluginId, options = {}) {
  const plugins = await loadAllPlugins(options);
  const found = plugins.find(plugin => plugin.manifest.id === pluginId);
  if (!found) throw new Error("未找到插件：" + pluginId);
  return found;
}

async function invokePluginAction(pluginId, scope, action, payload, options = {}) {
  const plugin = await getPlugin(pluginId, options);
  const expert = options.expert && plugin.getExpertGuidanceSnapshot &&
    (action === "guidance.saveEntry" || action === "guidance.resetEntry");
  return plugin.handleBridgeAction(scope, action, expert ? { ...payload, expert: true } : payload);
}

// 复用实际挂载的实例，只向本机聊天宿主传递静态声明和加载结果。
async function expertSources(enabledIds,options={}) {
  const {descriptors} = await ensureScan(options);
  const enabled = resolveEnabledSet(enabledIds,descriptors.map(d=>d.manifest.id));
  const plugins = options.metadataOnly ? [] : await loadAllPlugins(options);
  return descriptors.filter(d=>enabled.has(d.manifest.id)).map(({pluginDir,manifest})=>{
    const api = plugins.find(p=>p.manifest.id===manifest.id);
    return {pluginDir,manifest,loaded:!!api,ready:!!api && api.manifest.version===manifest.version &&
      typeof api.registerExpertTools==="function" && typeof api.getExpertGuidanceSnapshot==="function"};
  });
}

async function getPluginGuidanceSnapshots(enabledIds, options = {}) {
  const plugins = await loadAllPlugins(options);
  const enabledSet = resolveEnabledSet(
    enabledIds,
    plugins.map(plugin => plugin.manifest.id),
  );
  const active = plugins.filter(plugin => enabledSet.has(plugin.manifest.id) &&
    (!options.pluginId || options.pluginId === plugin.manifest.id));
  return Promise.all(active.map(plugin => plugin.getExpertGuidanceSnapshot?.() ?? plugin.getGuidanceSnapshot("embedded")));
}

async function resolvePluginAsset(pluginId, workspaceRoot, relativePath, options = {}) {
  const { realpath } = require("node:fs/promises");
  const { baseRoot: base, target } = await pluginPath(pluginId, workspaceRoot, relativePath, options);
  const [root, scope, asset] = await Promise.all([workspaceRoot, base, target].map(file => realpath(file)));
  assertInside(root, scope);
  return assertInside(scope, asset);
}

async function resolvePluginWorkspacePath(pluginId, workspaceRoot, relativePath, options = {}) {
  return (await pluginPath(pluginId, workspaceRoot, relativePath, options)).target;
}

async function pluginPath(pluginId, workspaceRoot, relativePath, options) {
  const plugin = await findDescriptor(pluginId, options);
  if (!plugin) throw Error("未找到插件：" + pluginId);
  const pluginDir = plugin.manifest.workspaceDir;
  const baseRoot = path.resolve(workspaceRoot, pluginDir);
  const clean = String(relativePath ?? "").replaceAll("\\", "/").replace(/^\/+/, "");
  if (!clean) return { baseRoot, target: baseRoot };
  const target = clean.startsWith(pluginDir + "/")
    ? path.resolve(workspaceRoot, clean)
    : path.resolve(baseRoot, clean);
  return { baseRoot, target: assertInside(baseRoot, target) };
}

/**
 * 把插件自带的 dist-ui 静态资源路径解析为磁盘绝对路径。
 * 严格限制在插件自己的 uiDistDir 内，越界一律拒绝。
 */
async function resolvePluginUiAssetPath(pluginId, relPath, options = {}) {
  const descriptor = await findDescriptor(pluginId, options);
  if (!descriptor) {
    throw pluginUiError(PLUGIN_UI_ERROR_NOT_FOUND, "未找到插件：" + pluginId);
  }
  if (!descriptor.uiDistDir) {
    throw pluginUiError(
      PLUGIN_UI_ERROR_NOT_FOUND,
      "插件 " + pluginId + " 未声明前端资源目录（manifest.ui.distDir）",
    );
  }
  const clean = String(relPath ?? "").replaceAll("\\", "/").replace(/^\/+/, "");
  const target =
    clean === ""
      ? path.resolve(descriptor.uiDistDir, descriptor.uiEntryHtml ?? "index.html")
      : path.resolve(descriptor.uiDistDir, clean);
  try {
    return assertInside(descriptor.uiDistDir, target);
  } catch {
    throw pluginUiError(
      PLUGIN_UI_ERROR_PATH_ESCAPE,
      "路径越界：" + clean + "（必须位于 " + descriptor.uiDistDir + " 内）",
    );
  }
}

function standaloneBaseUrl(standalone) {
  return "http://127.0.0.1:" + standalone.defaultPort;
}

function standaloneHealthUrl(standalone) {
  const healthPath = String(standalone.healthPath ?? "/");
  return standaloneBaseUrl(standalone) + (healthPath.startsWith("/") ? healthPath : "/" + healthPath);
}

/** 通用独立小核健康探测：任何声明了 standalone 的插件都走同一条路径。 */
async function probePluginStandalone(standalone) {
  try {
    const res = await fetch(standaloneHealthUrl(standalone), {
      signal: AbortSignal.timeout(1200),
    });
    if (!res.ok) return null;
    const text = await res.text();
    if (!text) return {};
    try {
      return JSON.parse(text);
    } catch {
      return {};
    }
  } catch {
    return null;
  }
}

async function switchStandaloneWorkspace(standalone, workspaceRoot) {
  if (!standalone.switchWorkspacePath || !workspaceRoot) return;
  const target =
    standaloneBaseUrl(standalone) +
    (standalone.switchWorkspacePath.startsWith("/")
      ? standalone.switchWorkspacePath
      : "/" + standalone.switchWorkspacePath);
  await fetch(target, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ workspaceRoot }),
    signal: AbortSignal.timeout(2000),
  }).catch(() => undefined);
}

/**
 * 一键启动插件独立小核并在浏览器打开其主页。
 * 端口、健康路径、工作区切换路径与 CLI 入口全部来自 manifest.standalone。
 */
async function ensurePluginStandaloneRunning(pluginId, options = {}) {
  if (process.env.DASHBEAR_DEV_PROFILE) throw Error("开发模式只运行嵌入式插件。");
  const descriptor = await findDescriptor(pluginId, options);
  const standalone = descriptor?.manifest?.standalone;
  if (!descriptor || !standalone) {
    throw new Error("插件 " + pluginId + " 未声明独立小核（manifest.standalone）");
  }
  const workspaceRoot =
    typeof options.workspaceRoot === "string" && options.workspaceRoot.trim()
      ? path.resolve(options.workspaceRoot.trim())
      : undefined;

  const existing = await probePluginStandalone(standalone);
  if (existing) {
    await switchStandaloneWorkspace(standalone, workspaceRoot);
    return {
      ok: true,
      running: true,
      started: false,
      uiUrl: existing.uiUrl || standaloneBaseUrl(standalone),
      endpoint: existing.endpoint || standaloneBaseUrl(standalone) + "/mcp",
    };
  }

  const cliPath = descriptor.standaloneCliPath;
  if (!cliPath || !existsSync(cliPath)) {
    throw new Error(
      "未找到插件 " + pluginId + " 的独立小核编译产物：" + (standalone.cliEntry ?? cliPath),
    );
  }

  const args = [cliPath];
  if (workspaceRoot) args.push("--root", workspaceRoot);

  const child = spawn(process.env.DASHBEAR_NODE_EXE ?? "node", args, {
    cwd: descriptor.pluginDir,
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  child.unref();

  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 180));
    const ready = await probePluginStandalone(standalone);
    if (ready) {
      await switchStandaloneWorkspace(standalone, workspaceRoot);
      return {
        ok: true,
        running: true,
        started: true,
        uiUrl: ready.uiUrl || standaloneBaseUrl(standalone),
        endpoint: ready.endpoint || standaloneBaseUrl(standalone) + "/mcp",
      };
    }
  }
  throw new Error(
    "插件 " + pluginId + " 独立小核启动超时（127.0.0.1:" + standalone.defaultPort + " 未就绪）",
  );
}

async function listCliCommands(root, enabledIds, options) {
  const { descriptors } = await ensureScan(options);
  const enabled = resolveEnabledSet(enabledIds, descriptors.map(item => item.manifest.id));
  return require("./cli-catalog.cjs").listCatalogs(root, descriptors.filter(item => enabled.has(item.manifest.id)));
}

module.exports = {
  expertSources,
  listCliCommands,
  listPlugins,
  getPlugin,
  invokePluginAction,
  getPluginGuidanceSnapshots,
  resolvePluginWorkspacePath,
  resolvePluginAsset,
  resolvePluginUiAssetPath,
  ensurePluginStandaloneRunning,
  probePluginStandalone,
  reloadPlugins,
  getPluginDiagnostics,
  loadAllPlugins,
  PLUGIN_UI_ERROR_NOT_FOUND,
  PLUGIN_UI_ERROR_PATH_ESCAPE,
};
