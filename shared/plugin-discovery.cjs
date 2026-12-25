"use strict";

const { existsSync, readdirSync, readFileSync } = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const MANIFEST_FILE_NAME = "dashbear-plugin.json";
const MANIFEST_SCHEMA_VERSION = 1;
const PLUGIN_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,47}$/;

function assertInside(root, candidate) {
  const resolvedRoot = path.resolve(root);
  const resolvedCandidate = path.resolve(candidate);
  const rel = path.relative(resolvedRoot, resolvedCandidate);
  if (rel === "" || (!rel.startsWith(`..${path.sep}`) && rel !== ".." && !path.isAbsolute(rel))) {
    return resolvedCandidate;
  }
  throw new Error(`路径越界：必须位于 ${resolvedRoot} 内`);
}

/**
 * 解析插件发现路径：只接受调用方显式给出的配置路径（plugins.paths）。
 * 不再默认扫描 <projectRoot>/plugins，也不再读取 DASHBEAR_PLUGINS_DIR。
 * 相对路径由配置层（内核配置 / 桌面配置）解析成绝对路径后传入。
 */
function resolvePluginPaths(options = {}) {
  const raw = options.pluginPaths;
  const list = Array.isArray(raw) ? raw : (raw === undefined || raw === null ? [] : [raw]);
  const paths = list
    .map(item => String(item).trim())
    .filter(item => item.length > 0)
    .map(item => path.resolve(item));
  return [...new Set(paths)];
}

function validateManifest(raw) {
  const errors = [];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, errors: ["dashbear-plugin.json 必须是 JSON 对象"] };
  }
  const requireString = (label, value) => {
    if (typeof value !== "string" || value.trim() === "") {
      errors.push(`字段 ${label} 必须是非空字符串`);
    }
  };
  for (const key of ["id", "displayName", "standaloneName", "version", "description", "workspaceDir", "entry", "uiIcon"]) {
    requireString(key, raw[key]);
  }
  if (typeof raw.id === "string" && !PLUGIN_ID_PATTERN.test(raw.id)) {
    errors.push(`插件 id 不合法：${raw.id}`);
  }
  if (raw.schemaVersion !== MANIFEST_SCHEMA_VERSION) {
    errors.push(`schemaVersion 必须为 ${MANIFEST_SCHEMA_VERSION}`);
  }
  if (raw.standaloneCommand !== undefined && typeof raw.standaloneCommand !== "string") {
    errors.push("standaloneCommand 必须是字符串");
  }
  const layer1 = raw.layer1;
  if (!layer1 || typeof layer1 !== "object" || Array.isArray(layer1)) {
    errors.push("缺少 layer1 段");
  } else {
    for (const key of ["title", "coverage", "assetLocation", "bootstrapTool"]) {
      requireString(`layer1.${key}`, layer1[key]);
    }
    if (!Array.isArray(layer1.tools) || layer1.tools.length === 0 || layer1.tools.some(tool => typeof tool !== "string")) {
      errors.push("layer1.tools 必须是非空字符串数组");
    }
  }
  if (raw.ui !== undefined) {
    if (!raw.ui || typeof raw.ui !== "object") {
      errors.push("ui 必须是对象");
    } else {
      if (raw.ui.links !== undefined) {
        const seen = new Set();
        if (!Array.isArray(raw.ui.links)) errors.push("ui.links 必须是数组");
        else for (const link of raw.ui.links) {
          if (typeof link?.kind !== "string" || !PLUGIN_ID_PATTERN.test(link.kind) || seen.has(link.kind)) {
            errors.push("ui.links 的 kind 应为唯一的小写标识符");
            continue;
          }
          seen.add(link.kind);
          requireString("ui.links.label", link.label);
          if (link.extensions !== undefined && (!Array.isArray(link.extensions) ||
              link.extensions.some(ext => typeof ext !== "string" || !/^\.[a-z0-9][a-z0-9._-]*$/i.test(ext)))) {
            errors.push("ui.links.extensions 需要 .pdf 形式的后缀数组");
          }
        }
      }
      if (raw.ui.mode !== "iframe") errors.push("ui.mode 目前只支持 iframe");
      if (typeof raw.ui.distDir !== "string" || raw.ui.distDir.trim() === "") errors.push("ui.distDir 必须是非空字符串");
      if (typeof raw.ui.entryHtml !== "string" || raw.ui.entryHtml.trim() === "") errors.push("ui.entryHtml 必须是非空字符串");
      if (raw.ui.inspector !== undefined) {
        if (!raw.ui.inspector || typeof raw.ui.inspector !== "object" || Array.isArray(raw.ui.inspector)) {
          errors.push("ui.inspector 必须是对象");
        } else {
          if (typeof raw.ui.inspector.label !== "string" || raw.ui.inspector.label.trim() === "" || raw.ui.inspector.label.trim().length > 32) {
            errors.push("ui.inspector.label 必须是 1-32 字的非空字符串");
          }
          if (
            raw.ui.inspector.query !== undefined &&
            (typeof raw.ui.inspector.query !== "string" || /[\0\r\n]/.test(raw.ui.inspector.query) || /^[a-z][a-z0-9+.-]*:/i.test(raw.ui.inspector.query.trim()))
          ) {
            errors.push("ui.inspector.query 必须是合法的查询串");
          }
        }
      }
    }
  }
  if (raw.installer !== undefined && raw.installer !== "./scripts/setup.mjs") {
    errors.push("installer 必须为 ./scripts/setup.mjs");
  }
  if (raw.standalone !== undefined) {
    if (!raw.standalone || typeof raw.standalone !== "object") {
      errors.push("standalone 必须是对象");
    } else {
      for (const key of ["label", "cliEntry", "healthPath"]) {
        if (typeof raw.standalone[key] !== "string" || raw.standalone[key].trim() === "") {
          errors.push(`standalone.${key} 必须是非空字符串`);
        }
      }
      const port = raw.standalone.defaultPort;
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        errors.push("standalone.defaultPort 必须是 1-65535 的整数");
      }
    }
  }
  if (raw.overview !== undefined) {
    if (!raw.overview || typeof raw.overview !== "object" || typeof raw.overview.action !== "string" || raw.overview.action.trim() === "") {
      errors.push("overview.action 必须是非空字符串");
    }
  }
  if (raw.artifactWorkspace !== undefined) {
    if (
      !raw.artifactWorkspace ||
      typeof raw.artifactWorkspace !== "object" ||
      Array.isArray(raw.artifactWorkspace) ||
      typeof raw.artifactWorkspace.action !== "string" ||
      raw.artifactWorkspace.action.trim() === ""
    ) {
      errors.push("artifactWorkspace.action 必须是非空字符串");
    } else if (
      raw.artifactWorkspace.listAction !== undefined &&
      (typeof raw.artifactWorkspace.listAction !== "string" || raw.artifactWorkspace.listAction.trim() === "")
    ) {
      errors.push("artifactWorkspace.listAction 必须是非空字符串");
    } else if (
      raw.artifactWorkspace.assetAction !== undefined &&
      (typeof raw.artifactWorkspace.assetAction !== "string" || raw.artifactWorkspace.assetAction.trim() === "")
    ) {
      errors.push("artifactWorkspace.assetAction 必须是非空字符串");
    } else if (
      raw.artifactWorkspace.referencesAction !== undefined &&
      (typeof raw.artifactWorkspace.referencesAction !== "string" || raw.artifactWorkspace.referencesAction.trim() === "")
    ) {
      errors.push("artifactWorkspace.referencesAction 必须是非空字符串");
    }
  }
  return { ok: errors.length === 0, errors };
}

function buildDescriptor(pluginDir, manifest) {
  const entryPath = assertInside(pluginDir, path.resolve(pluginDir, manifest.entry));
  const descriptor = {
    pluginDir,
    manifestPath: path.join(pluginDir, MANIFEST_FILE_NAME),
    manifest,
    entryPath,
    entryExists: existsSync(entryPath),
  };
  if (manifest.ui) {
    const uiDistDir = assertInside(pluginDir, path.resolve(pluginDir, manifest.ui.distDir));
    descriptor.uiDistDir = uiDistDir;
    descriptor.uiDistDirExists = existsSync(uiDistDir);

    descriptor.uiEntryHtml = manifest.ui.entryHtml;
  }
  if (manifest.standalone) {
    const standaloneCliPath = assertInside(pluginDir, path.resolve(pluginDir, manifest.standalone.cliEntry));
    descriptor.standaloneCliPath = standaloneCliPath;
    descriptor.standaloneCliExists = existsSync(standaloneCliPath);
  }
  return descriptor;
}

/**
 * 把一条配置路径解析为候选插件目录：
 * - 路径自身含 dashbear-plugin.json → 该路径本身就是一个插件；
 * - 否则扫描它的一级子目录，每个含清单的子目录算一个插件；
 * - 路径不存在只记诊断，绝不阻塞内核启动或其他插件。
 */
function collectPluginDirs(paths, diagnostics) {
  const dirs = [];
  for (const target of paths) {
    if (existsSync(path.join(target, MANIFEST_FILE_NAME))) {
      dirs.push(target);
      continue;
    }
    let entries;
    try {
      entries = readdirSync(target, { withFileTypes: true });
    } catch (error) {
      if (error && (error.code === "ENOENT" || error.code === "ENOTDIR")) {
        diagnostics.push({ level: "info", pluginDir: target, message: "插件路径不存在，跳过扫描" });
      } else {
        diagnostics.push({ level: "warning", pluginDir: target, message: `无法读取插件路径：${error.message}` });
      }
      continue;
    }
    for (const entry of [...entries].sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      const candidate = path.join(target, entry.name);
      if (!existsSync(path.join(candidate, MANIFEST_FILE_NAME))) continue;
      dirs.push(candidate);
    }
  }
  return dirs;
}

/**
 * 按配置路径发现插件并返回合法描述符与诊断。
 * 缺少 dashbear-plugin.json 的子目录静默跳过；非法清单、越界路径与重复 id 只记录诊断，
 * 绝不阻塞大核启动或其他正常插件。
 */
function discoverPlugins(options = {}) {
  const plugins = [];
  const diagnostics = [];
  const seenIds = new Map();
  for (const pluginDir of collectPluginDirs(resolvePluginPaths(options), diagnostics)) {
    const manifestPath = path.join(pluginDir, MANIFEST_FILE_NAME);
    let raw;
    try {
      if (process.env.DASHBEAR_DEV_PROFILE) {
        const root = path.join(process.env.DASHBEAR_DEV_PROFILE, "DashBear/plugins");
        if (!require("./development.cjs").inDevelopmentFolder(root, pluginDir)) {
          diagnostics.push({ level: "error", pluginDir, message: "开发模式请使用独立插件副本，放在 " + root });
          continue;
        }
      }
      raw = JSON.parse(readFileSync(manifestPath, "utf8"));
    } catch (error) {
      diagnostics.push({ level: "error", pluginDir, message: `dashbear-plugin.json 解析失败：${error.message}` });
      continue;
    }
    const validation = validateManifest(raw);
    if (!validation.ok) {
      diagnostics.push({ level: "error", pluginDir, message: `dashbear-plugin.json 校验失败：${validation.errors.join("；")}` });
      continue;
    }
    if (seenIds.has(raw.id)) {
      diagnostics.push({ level: "error", pluginDir, message: `插件 id 重复：${raw.id}（已由 ${seenIds.get(raw.id)} 提供）` });
      continue;
    }
    let descriptor;
    try {
      descriptor = buildDescriptor(pluginDir, raw);
    } catch (error) {
      diagnostics.push({ level: "error", pluginDir, message: `插件路径无法解析：${error.message}` });
      continue;
    }
    seenIds.set(raw.id, pluginDir);
    plugins.push(descriptor);
    if (!descriptor.entryExists) {
      diagnostics.push({ level: "warning", pluginDir, message: `插件入口尚未编译：${descriptor.entryPath}` });
    }
  }
  return { plugins, diagnostics };
}

/** 动态加载插件入口：约定导出 createDashBearPlugin(options?)，兼容 default 函数导出。 */
async function loadDiscoveredPlugin(descriptor, options = {}) {
  if (!descriptor || typeof descriptor.entryPath !== "string") {
    throw new Error("无效的插件描述符");
  }
  if (!descriptor.entryExists) {
    throw new Error(`插件入口未编译：${descriptor.entryPath}`);
  }
  const module = await import(pathToFileURL(descriptor.entryPath).href);
  const factory = typeof module.createDashBearPlugin === "function"
    ? module.createDashBearPlugin
    : typeof module.default === "function"
      ? module.default
      : null;
  if (!factory) {
    throw new Error(`插件入口缺少 createDashBearPlugin 导出：${descriptor.entryPath}`);
  }
  const plugin = await factory(options);
  if (!plugin || typeof plugin.registerMcpTools !== "function" || !plugin.manifest) {
    throw new Error(`插件入口返回的对象不满足 DashBearPlugin 契约：${descriptor.entryPath}`);
  }
  return plugin;
}

module.exports = {
  MANIFEST_FILE_NAME,
  MANIFEST_SCHEMA_VERSION,
  assertInside,
  resolvePluginPaths,
  validateManifest,
  discoverPlugins,
  loadDiscoveredPlugin,
};
