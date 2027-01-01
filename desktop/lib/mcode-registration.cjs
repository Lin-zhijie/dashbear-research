const { findNodeAtLocation, getNodeValue } = require("jsonc-parser");
const { TOKEN_ENV } = require("./agent-token-env.cjs");

const description = "DashBear 科研内核";
const fields = new Set(["type", "url", "headers", "enabled", "description", "configured", "builtin"]);

// MiniMax Code reads user-level headers literally. Keep the credential in the main
// process and persist it only as part of an explicit registration or refresh.
function mcodeEntry({ endpoint, token }) {
  if (typeof token !== "string" || !token.trim()) throw Error("缺少 MiniMax Code 接入凭据。");
  return {
    type: "streamable-http", url: endpoint, headers: { Authorization: "Bearer " + token },
    enabled: true, description,
  };
}

function inspectMcodeEntry(node, expected) {
  const conflict = { registered: false, blocked: "同名服务与 DashBear 的配置不同，请在 MiniMax Code 中核对。原配置已保留。" };
  if (node.type !== "object") return conflict;
  const value = getNodeValue(node);
  const keys = Object.keys(value);
  // Recognize earlier snippets and the two defaults added when MiniMax saves them.
  // Never replace a custom server or silently discard extra fields on disconnect.
  if (keys.length !== node.children.length || keys.some(key => !fields.has(key))
    || value.url !== expected.url || ![undefined, "http", "streamable-http"].includes(value.type)
    || (value.description !== undefined && value.description !== description)
    || (value.enabled !== undefined && typeof value.enabled !== "boolean")
    || (value.configured !== undefined && value.configured !== true)
    || (value.builtin !== undefined && value.builtin !== false)) return conflict;

  const headers = findNodeAtLocation(node, ["headers"]);
  if (headers && (headers.type !== "object" || headers.children.length > 1)) return conflict;
  const key = Object.keys(value.headers ?? {})[0];
  if (key !== undefined && (key.toLowerCase() !== "authorization" || typeof value.headers[key] !== "string")) return conflict;
  const auth = key === undefined ? undefined : value.headers[key];
  if (auth && !auth.startsWith("Bearer ")) return conflict;
  const current = auth === expected.headers.Authorization;
  if (!current && auth !== "Bearer ${" + TOKEN_ENV + "}" && value.description !== description) return conflict;
  const registered = value.enabled !== false;
  return { registered, needsHeader: registered && !current };
}

module.exports = { mcodeEntry, inspectMcodeEntry };
