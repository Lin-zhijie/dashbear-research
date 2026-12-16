const { promises: fs } = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { getRuntimeCredentials } = require("./config.cjs");
const { probeMcpReadiness } = require("./mcp-readiness.cjs");
const { ensurePersistentToken } = require("./agent-token-env.cjs");

const SERVER_NAME = "dashbear-research";
const SUPPORTED_TYPES = ["http", "streamable-http", "sse"];

/**
 * MiniMax Code 的 MCP 配置由它自己的运行时维护（本地数据目录下的 mcp.json）。
 * 管理台只读取该文件判断登记状态，并提供可粘贴的配置片段；
 * 写入和删除都留给 MiniMax Code 自己的 MCP 服务页，避免两个应用争写同一份配置。
 */
function configPath() {
  return path.resolve(
    process.env.DASHBEAR_MCODE_MCP_CONFIG
      ?? path.join(os.homedir(), ".minimax", "mcp.json"),
  );
}

async function readServers() {
  const target = configPath();
  let raw;
  try {
    raw = await fs.readFile(target, "utf8");
  } catch (error) {
    if (error && error.code === "ENOENT") return { exists: false, path: target, servers: {} };
    throw error;
  }
  try {
    const parsed = JSON.parse(raw.replace(/^\uFEFF/, ""));
    const servers = parsed && typeof parsed === "object"
      && parsed.mcpServers && typeof parsed.mcpServers === "object"
      ? parsed.mcpServers
      : {};
    return { exists: true, path: target, servers };
  } catch {
    return { exists: true, path: target, servers: {}, invalid: true };
  }
}

/**
 * MiniMax Code 的用户级 mcp.json 不展开 ${VAR}，请求头必须直接写当前内核 token，
 * 否则内核会把它判为 Invalid Bearer token。
 * 片段只经剪贴板交给用户粘贴：管理台不写入 MCode 的任何文件，也不把 token 回传到页面、日志或工具输出。
 */
function configSnippet(endpoint, token) {
  if (typeof token !== "string" || token.length === 0) {
    throw new Error("缺少当前内核 token，无法生成 MiniMax Code 配置片段");
  }
  return JSON.stringify({
    mcpServers: {
      [SERVER_NAME]: {
        type: "streamable-http",
        url: endpoint,
        headers: { Authorization: `Bearer ${token}` },
        enabled: true,
        description: "DashBear 科研内核",
      },
    },
  }, null, 2);
}

function readAuthorization(entry) {
  if (!entry || typeof entry !== "object") return undefined;
  const headers = entry.headers;
  if (!headers || typeof headers !== "object") return undefined;
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === "authorization" && typeof value === "string") return value;
  }
  return undefined;
}

/**
 * 已登记请求头能否直接用于握手。只做比较，从不回显 token。
 * placeholder 表示仍是未展开的 ${VAR}：MCode 用户级配置不会展开它。
 */
function authorizationState(entry, token) {
  const raw = readAuthorization(entry);
  if (raw === undefined) return "missing";
  if (raw.includes("${")) return "placeholder";
  return raw === `Bearer ${token}` ? "token" : "mismatch";
}

function headerWarning(state) {
  if (state === "placeholder") {
    return "已登记的请求头仍是未展开的 ${VAR} 占位符：MCode 用户级 mcp.json 不展开环境变量，握手会被内核判为 Invalid Bearer token；请重新点击「复制接入片段」并在 MCode 中覆盖保存";
  }
  if (state === "mismatch") {
    return "已登记的请求头与当前内核 token 不一致，握手会被内核判为 Invalid Bearer token；请重新点击「复制接入片段」并在 MCode 中覆盖保存";
  }
  return "已登记的请求头缺少 Authorization，握手会被内核拒绝；请重新点击「复制接入片段」并在 MCode 中覆盖保存";
}

/**
 * 分开报告“配置是否登记”和“协议是否连通”。
 * 独立探测使用内核自己的 token，不能证明 MiniMax Code 已用配置中的请求头连上，也不能证明当前会话已加载工具。
 */
async function inspectMcodeRegistration(credentials) {
  credentials ??= await getRuntimeCredentials({ agentOnly: true });
  const config = await readServers();
  const entry = config.servers[SERVER_NAME];
  const hasEntry = entry !== undefined && entry !== null && typeof entry === "object";
  const typeOk = hasEntry
    && (entry.type === undefined ? typeof entry.url === "string" : SUPPORTED_TYPES.includes(entry.type));
  const endpointMatches = hasEntry && entry.url === credentials.endpoint;
  const enabled = hasEntry && entry.enabled !== false;
  const registered = hasEntry && typeOk && endpointMatches && enabled;
  const header = hasEntry ? authorizationState(entry, credentials.token) : "missing";
  const connectivity = credentials.connectivity ?? await probeMcpReadiness(credentials.endpoint, credentials.token);
  let message;
  if (config.invalid) {
    message = `MiniMax Code 配置文件无法解析：${config.path}`;
  } else if (!config.exists) {
    message = `MiniMax Code 尚未登记 MCP（未找到 ${config.path}）；在 MCode 的 MCP 服务页粘贴配置片段完成登记`;
  } else if (!hasEntry) {
    message = `MiniMax Code 未登记 ${SERVER_NAME}；在 MCode 的 MCP 服务页粘贴配置片段完成登记`;
  } else if (!endpointMatches || !typeOk) {
    message = "MiniMax Code 已登记同名服务，但端点或传输方式与当前内核不一致";
  } else if (!enabled) {
    message = "MiniMax Code 已登记但处于停用状态，请在 MCode 中启用";
  } else if (connectivity.ready) {
    message = `MiniMax Code MCP 已登记；独立探测握手、工具发现及调用成功（${connectivity.protocolVersion}，${connectivity.toolCount} 个工具）；探测使用内核自己的 token，MCode 会话加载状态待客户端确认`;
  } else {
    message = `MiniMax Code MCP 已登记；协议探测失败：${connectivity.stage}，${connectivity.message}`;
  }
  if (registered && header !== "token") {
    message = `${message}；${headerWarning(header)}`;
  }
  return {
    ok: registered && connectivity.ready,
    registered,
    ready: connectivity.ready,
    headerState: header,
    connectivity,
    endpoint: credentials.endpoint,
    configPath: config.path,
    writable: false,
    manualIssue: config.invalid ? "invalid" : !hasEntry ? "missing" : !endpointMatches || !typeOk ? "conflict" : !enabled ? "disabled" : undefined,
    message,
    checkedAt: new Date().toISOString(),
  };
}

/** 准备登记：保证共享 token 环境变量存在，返回可粘贴片段；不写 MiniMax Code 的任何文件。 */
async function prepareMcodeRegistration() {
  const credentials = await getRuntimeCredentials({ agentOnly: true });
  const tokenResult = await ensurePersistentToken(credentials.token);
  const state = await inspectMcodeRegistration();
  return {
    ok: tokenResult.ok,
    envUpdated: tokenResult.ok,
    snippet: configSnippet(credentials.endpoint, credentials.token),
    endpoint: credentials.endpoint,
    configPath: configPath(),
    registered: state.registered,
    ready: state.ready,
    headerState: state.headerState,
    message: `${tokenResult.message}；片段内的请求头已写入当前内核 token（MCode 用户级配置不展开环境变量）；在 MiniMax Code 的「MCP 服务」页面选择 JSON 模式粘贴片段并保存，保存后由 MCode 自行连接该服务`,
    checkedAt: new Date().toISOString(),
  };
}

module.exports = {
  SERVER_NAME,
  configPath,
  configSnippet,
  inspectMcodeRegistration,
  prepareMcodeRegistration,
};
