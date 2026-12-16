const { promises: fs } = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { getRuntimeCredentials } = require("./config.cjs");
const { probeMcpReadiness } = require("./mcp-readiness.cjs");

const SERVER_NAME = "dashbear-research";

/**
 * Antigravity 全局 MCP 配置文件路径（默认 ~/.gemini/config/mcp_config.json）。
 * 支持通过 DASHBEAR_ANTIGRAVITY_MCP_CONFIG 覆盖，用于测试与冒烟隔离。
 */
function configPath() {
  return path.resolve(
    process.env.DASHBEAR_ANTIGRAVITY_MCP_CONFIG
      ?? path.join(os.homedir(), ".gemini", "config", "mcp_config.json"),
  );
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

async function readConfigFile() {
  const target = configPath();
  let raw;
  try {
    raw = await fs.readFile(target, "utf8");
  } catch (error) {
    if (error && error.code === "ENOENT") {
      return { exists: false, empty: false, path: target, root: {}, servers: {}, invalid: false };
    }
    throw error;
  }
  const trimmed = raw.replace(/^\uFEFF/, "").trim();
  if (trimmed.length === 0) {
    return { exists: true, empty: true, path: target, root: {}, servers: {}, invalid: false };
  }
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { exists: true, empty: false, path: target, root: {}, servers: {}, invalid: true };
  }
  if (!isPlainObject(parsed)) {
    return { exists: true, empty: false, path: target, root: {}, servers: {}, invalid: true };
  }
  if (parsed.mcpServers !== undefined && !isPlainObject(parsed.mcpServers)) {
    return { exists: true, empty: false, path: target, root: {}, servers: {}, invalid: true };
  }
  return {
    exists: true,
    empty: false,
    path: target,
    root: parsed,
    servers: parsed.mcpServers ?? {},
    invalid: false,
  };
}

async function writeConfigAtomic(target, content) {
  await fs.mkdir(path.dirname(target), { recursive: true });
  const temporary = `${target}.${process.pid}.${Date.now()}.tmp`;
  try {
    await fs.writeFile(temporary, content, { encoding: "utf8", mode: 0o600 });
    await fs.rename(temporary, target);
  } finally {
    await fs.rm(temporary, { force: true }).catch(() => undefined);
  }
}

function readAuthorization(entry) {
  if (!isPlainObject(entry) || !isPlainObject(entry.headers)) return undefined;
  for (const [key, value] of Object.entries(entry.headers)) {
    if (key.toLowerCase() === "authorization" && typeof value === "string") return value;
  }
  return undefined;
}

/**
 * 判断已登记请求头能否直接用于握手。只做比较，从不回显 token。
 * Antigravity 的 mcp_config.json 不展开操作系统环境变量，${VAR} 会按字面发送导致 401。
 */
function authorizationState(entry, token) {
  const raw = readAuthorization(entry);
  if (raw === undefined) return "missing";
  if (raw.includes("${")) return "placeholder";
  return raw === `Bearer ${token}` ? "token" : "mismatch";
}

function headerWarning(state) {
  if (state === "placeholder") {
    return "已登记的请求头仍是未展开的 ${VAR} 占位符：Antigravity mcp_config.json 不展开环境变量，握手会被内核判为 Invalid Bearer token；请点击「接入」更新配置";
  }
  if (state === "mismatch") {
    return "已登记的请求头与当前内核 token 不一致，握手会被内核判为 Invalid Bearer token；请点击「接入」同步最新 token";
  }
  return "已登记的请求头缺少 Authorization，握手会被内核拒绝；请点击「接入」补全请求头";
}

function entryEndpoint(entry) {
  if (!isPlainObject(entry)) return undefined;
  if (typeof entry.url === "string") return entry.url;
  // Antigravity 文档同时接受旧字段 serverUrl。
  if (typeof entry.serverUrl === "string") return entry.serverUrl;
  return undefined;
}

/**
 * 分开报告“配置是否登记”、“请求头状态”和“协议是否连通”。
 * 独立探测使用内核自己的 token，不能证明 Antigravity 当前会话已经加载工具。
 */
async function inspectAntigravityRegistration(credentials) {
  credentials ??= await getRuntimeCredentials({ agentOnly: true });
  const config = await readConfigFile();
  const entry = config.servers[SERVER_NAME];
  const hasEntry = isPlainObject(entry);
  const endpointMatches = hasEntry && entryEndpoint(entry) === credentials.endpoint;
  const enabled = hasEntry && entry.disabled !== true;
  const registered = hasEntry && endpointMatches && enabled;
  const header = hasEntry ? authorizationState(entry, credentials.token) : "missing";
  const connectivity = credentials.connectivity ?? await probeMcpReadiness(credentials.endpoint, credentials.token);
  let message;
  if (config.invalid) {
    message = `Antigravity 配置文件无法解析：${config.path}`;
  } else if (!config.exists) {
    message = `Antigravity 尚未登记 DashBear MCP（未找到 ${config.path}）`;
  } else if (config.empty || !hasEntry) {
    message = `Antigravity 未登记 ${SERVER_NAME}（${config.path}）`;
  } else if (!endpointMatches) {
    message = "Antigravity 已登记同名服务，但端点与当前内核不一致，需要重新接入";
  } else if (!enabled) {
    message = "Antigravity 已登记但处于停用状态（disabled: true），请点击「接入」重新启用";
  } else if (connectivity.ready) {
    message = `Antigravity MCP 已登记；独立探测握手、工具发现及调用成功（${connectivity.protocolVersion}，${connectivity.toolCount} 个工具）；Antigravity 需刷新 MCP 或开启新会话加载工具，会话加载状态待客户端确认`;
  } else {
    message = `Antigravity MCP 已登记；协议探测失败：${connectivity.stage}，${connectivity.message}`;
  }
  if (registered && header !== "token") {
    message = `${message}；${headerWarning(header)}`;
  }
  return {
    ok: registered && header === "token" && connectivity.ready,
    registered,
    ready: connectivity.ready,
    headerState: header,
    blocked: config.invalid ? "配置文件无法解析，请先在客户端修复。"
      : Object.hasOwn(config.servers, SERVER_NAME) && (!endpointMatches || !enabled || header !== "token"
        || Object.keys(entry).some(k => !["url", "serverUrl", "headers", "disabled"].includes(k))
        || Object.keys(entry.headers ?? {}).length !== 1)
        ? "已有同名服务被停用或配置不同，请在客户端核对后重新检测。" : undefined,
    connectivity,
    endpoint: credentials.endpoint,
    configPath: config.path,
    message,
    checkedAt: new Date().toISOString(),
  };
}

/**
 * 写入或更新 Antigravity 全局 mcp_config.json 中的 dashbear-research 条目。
 * 保留文件里的其他顶级字段与其他 MCP 服务器；配置文件无法解析时拒绝覆盖。
 */
async function registerWithAntigravity() {
  const credentials = await getRuntimeCredentials({ agentOnly: true });
  if (typeof credentials.token !== "string" || credentials.token.length === 0) {
    throw new Error("缺少当前内核 token，无法写入 Antigravity MCP 配置");
  }
  const config = await readConfigFile();
  if (config.invalid) {
    return {
      ok: false,
      registered: false,
      headerState: "missing",
      endpoint: credentials.endpoint,
      configPath: config.path,
      message: `Antigravity 配置文件无法解析，管理台未改写：${config.path}`,
      checkedAt: new Date().toISOString(),
    };
  }
  const nextRoot = {
    ...config.root,
    mcpServers: {
      ...config.servers,
      [SERVER_NAME]: {
        url: credentials.endpoint,
        headers: {
          Authorization: `Bearer ${credentials.token}`,
        },
      },
    },
  };
  const serialized = `${JSON.stringify(nextRoot, null, 2)}\n`;
  let currentRaw = "";
  if (config.exists) {
    currentRaw = await fs.readFile(config.path, "utf8");
  }
  if (currentRaw !== serialized) {
    await writeConfigAtomic(config.path, serialized);
  }
  return inspectAntigravityRegistration();
}

/**
 * 仅移除 mcpServers.dashbear-research，保留其他 MCP 服务器和顶级配置。
 * 不删除配置文件本身，也不清除与其他客户端共用的 DASHBEAR_KERNEL_TOKEN。
 */
async function unregisterFromAntigravity() {
  const config = await readConfigFile();
  if (config.invalid) {
    return {
      ok: false,
      registered: false,
      configPath: config.path,
      message: `Antigravity 配置文件无法解析，管理台未改写：${config.path}`,
      checkedAt: new Date().toISOString(),
    };
  }
  if (!config.exists || config.empty || !Object.prototype.hasOwnProperty.call(config.servers, SERVER_NAME)) {
    return {
      ok: true,
      registered: false,
      configPath: config.path,
      message: `Antigravity 本来没有登记 ${SERVER_NAME}`,
      checkedAt: new Date().toISOString(),
    };
  }
  const remainingServers = { ...config.servers };
  delete remainingServers[SERVER_NAME];
  const nextRoot = {
    ...config.root,
    mcpServers: remainingServers,
  };
  await writeConfigAtomic(config.path, `${JSON.stringify(nextRoot, null, 2)}\n`);
  return {
    ok: true,
    registered: false,
    configPath: config.path,
    message: `已移除 Antigravity 的 ${SERVER_NAME} 登记，保留了其他 MCP 服务器配置`,
    checkedAt: new Date().toISOString(),
  };
}

module.exports = {
  SERVER_NAME,
  configPath,
  inspectAntigravityRegistration,
  registerWithAntigravity,
  unregisterFromAntigravity,
};
