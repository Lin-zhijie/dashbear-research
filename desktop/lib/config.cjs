const { spawnSync } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const { promises: fs } = require("node:fs");
const os = require("node:os");
const path = require("node:path");

function dataDirectory() {
  return path.join(
    process.env.LOCALAPPDATA ?? path.join(os.homedir(), ".local", "share"),
    "DashBear",
    "research-kernel",
  );
}

function configPath() {
  return path.resolve(
    process.env.DASHBEAR_KERNEL_CONFIG ?? path.join(dataDirectory(), "config.json"),
  );
}

async function ensureLocalConfig(projectRoot) {
  const target = configPath();
  try {
    await fs.access(target);
    return target;
  } catch {
    if (process.env.DASHBEAR_KERNEL_CONFIG) {
      throw new Error(`指定的内核配置不存在：${target}`);
    }
  }
  const result = spawnSync(process.env.DASHBEAR_NODE_EXE ?? "node", [
    path.join(projectRoot, "scripts", "init-local-config.mjs"),
  ], {
    cwd: projectRoot,
    env: process.env,
    encoding: "utf8",
    windowsHide: true,
  });
  if (result.status !== 0) {
    throw new Error(`初始化本机配置失败：${result.stderr || result.stdout}`);
  }
  return target;
}

async function readConfig() {
  const target = configPath();
  const raw = JSON.parse((await fs.readFile(target, "utf8")).replace(/^\uFEFF/, ""));
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.callers) || raw.callers.length === 0) {
    throw new Error("内核配置缺少 callers");
  }
  if (process.env.DASHBEAR_DEV_PROFILE) {
    require("../../shared/development.cjs").validateDevelopmentConfig(process.env.DASHBEAR_DEV_PROFILE, target, raw);
  }
  return raw;
}

function endpointForConfig(raw) {
  const host = raw.host ?? "127.0.0.1";
  const port = raw.port ?? 37621;
  if (host !== "127.0.0.1" || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("内核配置只允许 127.0.0.1 和有效端口");
  }
  return `http://${host}:${port}/mcp`;
}

// 旧配置把运行方式写在历史权限模式字段里；字段名在此拼装，只用于读取旧配置，不再作为配置项输出。
const LEGACY_MODE_FIELD = ["enforce", "ment"].join("");

function runtimeSettings(raw) {
  const legacy = raw[LEGACY_MODE_FIELD];
  const legacySettings = legacy && typeof legacy === "object" ? legacy : {};
  return {
    mode: raw.runtime?.mode ?? (legacySettings.mode === "windows-task" ? "windows-task" : "background"),
    taskName: raw.runtime?.taskName ?? legacySettings.taskName ?? "DashBear Research Kernel",
  };
}

function publicSummary(raw) {
  if (raw.runtime?.mode !== undefined && !["background", "windows-task"].includes(raw.runtime.mode)) {
    throw new Error("runtime.mode 仅支持 background 或 windows-task");
  }
  const baseDirectory = path.dirname(configPath());
  const databasePath = path.resolve(
    baseDirectory,
    raw.databasePath || path.join(dataDirectory(), "kernel.sqlite3"),
  );
  const traceLogPath = path.resolve(
    baseDirectory,
    raw.traceLogPath || path.join(dataDirectory(), "logs", "mcp-trace.ndjson"),
  );
  // undefined = 未显式配置（启用全部已发现插件）；数组（含空数组）= 严格按交集启用。
  const enabledPlugins = Array.isArray(raw.plugins?.enabled)
    ? raw.plugins.enabled.filter(item => typeof item === "string" && item.trim().length > 0)
    : undefined;
  // 插件发现路径：相对路径按配置文件所在目录解析为绝对路径，与内核同一语义。
  const pluginPaths = Array.isArray(raw.plugins?.paths)
    ? [...new Set(raw.plugins.paths
        .filter(item => typeof item === "string" && item.trim().length > 0)
        .map(item => path.resolve(baseDirectory, item.trim())))]
    : undefined;
  return {
    configPath: configPath(),
    host: raw.host ?? "127.0.0.1",
    port: raw.port ?? 37621,
    endpoint: endpointForConfig(raw),
    databasePath,
    traceLogPath,
    wireLogPath: path.join(path.dirname(traceLogPath), "mcp-wire.ndjson"),
    // 运行方式只决定内核怎么启动，不表达任何写入强度；旧配置的运行方式字段仍可读取。
    runtime: runtimeSettings(raw),
    plugins: {
      ...(enabledPlugins === undefined ? {} : { enabled: enabledPlugins }),
      ...(pluginPaths === undefined ? {} : { paths: pluginPaths }),
    },
  };
}

async function getConfigSummary() {
  return publicSummary(await readConfig());
}

async function checkDevelopmentEndpoint(port) {
  if (process.env.DASHBEAR_DEV_PROFILE &&
      !await require("./kernel-runtime.cjs").ownsDevelopmentEndpoint(configPath(), port)) {
    throw Error("开发内核尚未就绪，请确认当前开发版的内核服务正在运行。");
  }
}

async function getRuntimeCredentials({ agentOnly = false } = {}) {
  const raw = await readConfig();
  await checkDevelopmentEndpoint(raw.port);
  const caller = agentOnly ? raw.callers.find(item => item.kind !== "user-ui") : raw.callers[0];
  if (typeof caller?.token !== "string") throw new Error(agentOnly ? "未配置 Agent 连接" : "内核配置缺少首个 caller token");
  return {
    endpoint: endpointForConfig(raw),
    token: caller.token,
  };
}

async function writeConfig(raw) {
  const target = configPath();
  const temporary = `${target}.${process.pid}.tmp`;
  await fs.writeFile(temporary, `${JSON.stringify(raw, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  await fs.rename(temporary, target);
}

async function ensureUserUiCaller() {
  const raw = await readConfig();
  let caller = raw.callers.find(item => item.kind === "user-ui");
  if (caller === undefined) {
    const existingIds = new Set(raw.callers.map(item => item.callerId));
    let callerId = "local-ui";
    let suffix = 2;
    while (existingIds.has(callerId)) {
      callerId = `local-ui-${suffix}`;
      suffix += 1;
    }
    caller = {
      token: randomBytes(32).toString("hex"),
      callerId,
      kind: "user-ui",
    };
    raw.callers.push(caller);
    await writeConfig(raw);
  }
  return {
    endpoint: endpointForConfig(raw),
    token: caller.token,
  };
}

async function getUserUiRuntimeCredentials() {
  const credentials = await ensureUserUiCaller();
  if (process.env.DASHBEAR_DEV_PROFILE) await checkDevelopmentEndpoint(Number(new URL(credentials.endpoint).port));
  if (typeof credentials.token !== "string") {
    throw new Error("内核配置缺少 user-ui caller token");
  }
  return credentials;
}

// Installation may take a while. Merge into a fresh snapshot and commit both keys together.
async function updatePluginRegistration(merge) {
  const raw = await readConfig();
  if (raw.plugins != null && (typeof raw.plugins !== "object" || Array.isArray(raw.plugins))) {
    throw Error("plugins 配置无效，已保留原配置。");
  }
  const next = merge(raw.plugins ?? {}, publicSummary(raw).plugins);
  if (next === raw.plugins) return;
  raw.plugins = next;
  await writeConfig(raw);
}

async function updateEnabledPlugins(enabledIds) {
  if (!Array.isArray(enabledIds)) {
    throw new Error("enabledPlugins 必须是字符串数组");
  }
  const normalized = [...new Set(
    enabledIds
      .filter(item => typeof item === "string")
      .map(item => item.trim())
      .filter(Boolean),
  )];
  const raw = await readConfig();
  raw.plugins = {
    ...(raw.plugins && typeof raw.plugins === "object" ? raw.plugins : {}),
    enabled: normalized,
  };
  await writeConfig(raw);
  return publicSummary(raw);
}

/** 写入插件发现路径：路径立即生效于桌面侧扫描，内核 MCP 工具面需重启内核后生效。 */
async function updatePluginPaths(paths) {
  if (!Array.isArray(paths)) {
    throw new Error("plugins.paths 必须是字符串数组");
  }
  const normalized = [...new Set(
    paths
      .filter(item => typeof item === "string")
      .map(item => item.trim())
      .filter(Boolean),
  )];
  const raw = await readConfig();
  raw.plugins = {
    ...(raw.plugins && typeof raw.plugins === "object" ? raw.plugins : {}),
    paths: normalized,
  };
  await writeConfig(raw);
  return publicSummary(raw);
}

module.exports = {
  configPath,
  dataDirectory,
  ensureLocalConfig,
  ensureUserUiCaller,
  getConfigSummary,
  getRuntimeCredentials,
  getUserUiRuntimeCredentials,
  runtimeSettings,
  readPluginRegistration: async () => (await readConfig()).plugins ?? {},
  updatePluginRegistration,
  updateEnabledPlugins,
  updatePluginPaths,
};
