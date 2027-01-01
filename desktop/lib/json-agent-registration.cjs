const { promises: fs } = require("node:fs");
const { randomUUID } = require("node:crypto");
const { isDeepStrictEqual } = require("node:util");
const path = require("node:path");
const { parseTree, findNodeAtLocation, getNodeValue, applyEdits, modify } = require("jsonc-parser");
const { TOKEN_ENV, ensurePersistentToken } = require("./agent-token-env.cjs");
const { mcodeEntry, inspectMcodeEntry } = require("./mcode-registration.cjs");
const { configPath } = require("./config.cjs");

const id = "dashbear-research";
function registration({ format, config, command }, credentials) {
  if (format === "stdio") {
    const args = [path.join(__dirname, "mcp-stdio.cjs"), configPath(), config];
    if (![command, ...args].every(p => typeof p === "string" && path.isAbsolute(p))) throw Error("本地 MCP 命令路径无效。");
    return { group: "mcpServers", entry: { command, args } };
  }
  if (format === "mcode") return { group: "mcpServers", entry: mcodeEntry(credentials) };
  const { endpoint } = credentials;
  const group = format === "opencode" ? "mcp" : format === "vscode" ? "servers" : "mcpServers";
  const env = format === "opencode" ? "{env:" + TOKEN_ENV + "}"
    : ["vscode", "cursor", "windsurf"].includes(format) ? "${env:" + TOKEN_ENV + "}" : "${" + TOKEN_ENV + "}";
  const headers = { Authorization: "Bearer " + env };
  const entry = {
    http: { type: "http", url: endpoint, headers },
    vscode: { type: "http", url: endpoint, headers },
    cursor: { url: endpoint, headers },
    windsurf: { serverUrl: endpoint, headers },
    httpUrl: { httpUrl: endpoint, headers },
    copilot: { type: "http", url: endpoint, headers, tools: ["*"] },
    opencode: { type: "remote", url: endpoint, headers, enabled: true, oauth: false },
  }[format];
  if (!entry) throw Error("不支持该客户端配置格式");
  return { group, entry, usesEnv: true };
}

async function read(target) {
  try {
    const info = await fs.lstat(target);
    if (!info.isFile() || info.size > 16 * 1024 * 1024) throw Error("请在客户端管理此配置文件。");
    return await fs.readFile(target, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

function inspect(raw, agent, { group, entry }) {
  const { format } = agent;
  const text = raw?.trim() ? raw.replace(/^\uFEFF/, "") : "{}\n";
  if (["mcode", "stdio", "windsurf"].includes(format) && raw?.trim()) {
    try { JSON.parse(raw); }
    catch { return { registered: false, blocked: "配置不是有效的 JSON，请修复后重新检测。" }; }
  }
  const errors = [];
  const tree = parseTree(text, errors, { allowTrailingComma: true });
  const section = tree && findNodeAtLocation(tree, [group]);
  const repeated = (node, key) => node?.children?.filter(p => p.children?.[0].value === key).length > 1;
  if (errors.length || tree?.type !== "object" || (section && section.type !== "object")
    || repeated(tree, group) || repeated(section, id)) {
    return { registered: false, blocked: "配置格式异常或存在重复键，请在客户端修复后重新检测。" };
  }
  const node = findNodeAtLocation(tree, [group, id]);
  if (!node) return { registered: false };
  // getNodeValue only keeps the last occurrence. Never claim a shadowed command or header.
  for (const object of [node, findNodeAtLocation(node, ["headers"])]) {
    if (object?.type !== "object") continue;
    const keys = object.children.map(p => p.children[0].value);
    if (new Set(keys).size !== keys.length) return { registered: false, blocked: "同名服务中存在重复键，请核对后重新检测。" };
  }
  if (format === "mcode") return inspectMcodeEntry(node, entry);
  const value = getNodeValue(node);
  const exact = JSON.parse(JSON.stringify(value));
  if (!isDeepStrictEqual(exact, entry)) {
    return { registered: false, blocked: "同名服务配置与 DashBear 不同，请在客户端核对，管理台不会覆盖。" };
  }
  return { registered: true };
}

async function inspectJsonAgent(agent, credentials) {
  return inspect(await read(agent.config), agent, registration(agent, credentials));
}

async function setJsonAgent(agent, enabled, credentials, ensure = ensurePersistentToken) {
  const { config } = agent;
  const spec = registration(agent, credentials);
  const before = await read(config);
  const state = inspect(before, agent, spec);
  if (state.blocked) throw Error(state.blocked);
  if (enabled === state.registered && !state.needsHeader) return state;
  const { group, entry } = spec;
  const bom = before?.startsWith("\uFEFF") ? "\uFEFF" : "";
  const raw = before?.trim() ? before.slice(bom.length) : "{}\n";
  const edits = modify(raw, [group, id], enabled ? entry : undefined, {
    formattingOptions: { insertSpaces: true, tabSize: 2, eol: raw.includes("\r\n") ? "\r\n" : "\n" },
  });
  const updated = bom + applyEdits(raw, edits);
  const check = inspect(updated, agent, spec);
  if (check.blocked || check.needsHeader || check.registered !== enabled) throw Error("无法生成有效的配置。");
  const env = enabled && spec.usesEnv ? await ensure(credentials.token) : undefined;
  await fs.mkdir(path.dirname(config), { recursive: true });
  const temporary = config + "." + randomUUID() + ".tmp";
  try {
    await fs.writeFile(temporary, updated, { flag: "wx", mode: 0o600 });
    if (before !== await read(config)) throw Error("配置已在其他应用改变，请重新检测。");
    await fs.rename(temporary, config);
  } finally {
    await fs.rm(temporary, { force: true });
  }
  return { ...await inspectJsonAgent(agent, credentials), envUpdated: env?.ok };
}

module.exports = { inspectJsonAgent, setJsonAgent };
