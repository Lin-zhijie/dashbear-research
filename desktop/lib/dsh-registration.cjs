const { promises: fs } = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { getRuntimeCredentials } = require("./config.cjs");
const { probeMcpReadiness } = require("./mcp-readiness.cjs");
const { TOKEN_ENV, ensurePersistentToken } = require("./agent-token-env.cjs");

const ENTRY_ID = "dashbear-research-kernel";
const SERVER_NAME = "dashbear";
const PLUGIN_NAME = "@deepseek-ai/dsh-mcp-client";
const BEGIN = "# >>> dashbear-research-kernel (DashBear 管理台维护，勿手工修改) >>>";
const END = "# <<< dashbear-research-kernel <<<";

/**
 * DeepSeek Harness 的用户 patch 层。
 *
 * home 级 `cordis.patch.yml` 对本机所有 profile 生效；文件可能已经包含无关的用户 patch，
 * 因此只按标记增删本管理台自己的条目，绝不整文件覆盖。
 */
function dshHome() {
  return path.resolve(
    process.env.DASHBEAR_DSH_HOME
      ?? process.env.DSH_HOME
      ?? path.join(os.homedir(), ".dsh"),
  );
}

function patchPath() {
  return path.join(dshHome(), "cordis.patch.yml");
}

function renderEntry(endpoint) {
  return [
    BEGIN,
    "- insert:",
    "    - id: " + ENTRY_ID,
    "      name: '" + PLUGIN_NAME + "'",
    "      config:",
    "        serverName: " + SERVER_NAME,
    "        transport: streamable-http",
    "        url: " + endpoint,
    "        headers:",
    "          Authorization: !!js '`Bearer ${process.env." + TOKEN_ENV + "}`'",
    END,
  ].join("\n");
}

async function readPatch() {
  const target = patchPath();
  try {
    return { exists: true, path: target, content: await fs.readFile(target, "utf8") };
  } catch (error) {
    if (error && error.code === "ENOENT") return { exists: false, path: target, content: "" };
    throw error;
  }
}

function findManagedSpan(content) {
  const start = content.indexOf(BEGIN);
  if (start === -1) return undefined;
  const end = content.indexOf(END, start);
  if (end === -1) return undefined;
  return { start, end: end + END.length };
}

/** 管理台标记之外出现同 id 条目时拒绝改写，避免与用户手工配置重复导致 harness 加载失败。 */
function foreignEntryPresent(content, span) {
  const rest = span === undefined
    ? content
    : content.slice(0, span.start) + content.slice(span.end);
  return new RegExp("^\\s*(-\\s*)?id:\\s*" + ENTRY_ID + "\\s*$", "m").test(rest);
}

function newlineOf(content) {
  return content.includes("\r\n") ? "\r\n" : "\n";
}

function upsertEntry(content, block) {
  const newline = newlineOf(content);
  const normalized = block.replaceAll("\n", newline);
  const span = findManagedSpan(content);
  if (span !== undefined) {
    const updated = content.slice(0, span.start) + normalized + content.slice(span.end);
    return { content: updated, changed: updated !== content };
  }
  const head = content.trimEnd();
  const separator = head.length > 0 ? newline + newline : "";
  return { content: head + separator + normalized + newline, changed: true };
}

function removeEntry(content) {
  const newline = newlineOf(content);
  const span = findManagedSpan(content);
  if (span === undefined) return { content, changed: false, empty: false };
  const rest = (content.slice(0, span.start) + content.slice(span.end))
    .split(/\r?\n/)
    .filter(line => line.trim().length > 0)
    .join(newline);
  // Even a comments-only patch may be user-authored.
  const meaningful = rest.trim().length > 0;
  return {
    content: rest.length > 0 ? rest + newline : "",
    changed: true,
    empty: !meaningful,
  };
}

async function writePatch(target, content) {
  await fs.mkdir(path.dirname(target), { recursive: true });
  const temporary = `${target}.${process.pid}.${Date.now()}.tmp`;
  try {
    await fs.writeFile(temporary, content, "utf8");
    await fs.rename(temporary, target);
  } finally {
    await fs.rm(temporary, { force: true }).catch(() => undefined);
  }
}

/**
 * 分开报告“配置是否登记”和“协议是否连通”。
 * 独立探测使用内核自己的 token，不能证明 harness 进程已经读到环境变量或已加载工具。
 */
async function inspectDshRegistration(credentials) {
  credentials ??= await getRuntimeCredentials({ agentOnly: true });
  const patch = await readPatch();
  const span = findManagedSpan(patch.content);
  const foreign = foreignEntryPresent(patch.content, span);
  const block = span === undefined ? "" : patch.content.slice(span.start, span.end);
  const entryMatches = block.includes("url: " + credentials.endpoint)
    && block.includes("serverName: " + SERVER_NAME);
  const registered = span !== undefined && entryMatches && !foreign;
  const connectivity = credentials.connectivity ?? await probeMcpReadiness(credentials.endpoint, credentials.token);
  let message;
  if (foreign) {
    message = `检测到手工写入的 ${ENTRY_ID} 条目；管理台不会改写它，请先在 ${patch.path} 中调整或删除该条目`;
  } else if (span === undefined) {
    message = patch.exists
      ? `DeepSeek Harness 未登记 DashBear MCP（${patch.path} 中没有管理台条目）`
      : `DeepSeek Harness 未登记 DashBear MCP（尚未创建 ${patch.path}）`;
  } else if (!entryMatches) {
    message = "DeepSeek Harness 已登记，但端点或服务器名与当前内核不一致，需要重新登记";
  } else if (connectivity.ready) {
    message = `DeepSeek Harness MCP 已登记；独立探测握手、工具发现及调用成功（${connectivity.protocolVersion}，${connectivity.toolCount} 个工具）；harness 需重启以加载配置，会话加载状态待客户端确认`;
  } else {
    message = `DeepSeek Harness MCP 已登记；协议探测失败：${connectivity.stage}，${connectivity.message}`;
  }
  return {
    ok: registered && connectivity.ready,
    registered,
    ready: connectivity.ready,
    connectivity,
    endpoint: credentials.endpoint,
    patchPath: patch.path,
    foreign,
    message,
    checkedAt: new Date().toISOString(),
  };
}

async function registerWithDsh() {
  const credentials = await getRuntimeCredentials({ agentOnly: true });
  const patch = await readPatch();
  const span = findManagedSpan(patch.content);
  if (foreignEntryPresent(patch.content, span)) {
    return {
      ok: false,
      registered: false,
      envUpdated: false,
      endpoint: credentials.endpoint,
      patchPath: patch.path,
      foreign: true,
      message: `检测到手工写入的 ${ENTRY_ID} 条目；管理台不会改写它，请先在 ${patch.path} 中调整或删除该条目`,
      checkedAt: new Date().toISOString(),
    };
  }
  const tokenResult = await ensurePersistentToken(credentials.token);
  const updated = upsertEntry(patch.content, renderEntry(credentials.endpoint));
  if (updated.changed) await writePatch(patch.path, updated.content);
  const verified = await inspectDshRegistration();
  return {
    ...verified,
    ok: tokenResult.ok && verified.registered && verified.ready,
    envUpdated: tokenResult.ok,
    message: `${verified.message}${tokenResult.ok ? "" : "；用户环境变量更新失败"}`,
  };
}

async function unregisterFromDsh() {
  const patch = await readPatch();
  const span = findManagedSpan(patch.content);
  if (foreignEntryPresent(patch.content, span)) {
    return {
      ok: false,
      registered: false,
      patchPath: patch.path,
      foreign: true,
      message: `检测到手工写入的 ${ENTRY_ID} 条目；管理台不会改写它，请先在 ${patch.path} 中调整或删除该条目`,
      checkedAt: new Date().toISOString(),
    };
  }
  if (!patch.exists || span === undefined) {
    return {
      ok: true,
      registered: false,
      envUpdated: false,
      patchPath: patch.path,
      message: "DeepSeek Harness 本来没有管理台登记的条目",
      checkedAt: new Date().toISOString(),
    };
  }
  const removed = removeEntry(patch.content);
  if (removed.empty) await fs.rm(patch.path, { force: true });
  else await writePatch(patch.path, removed.content);
  return {
    ok: true,
    registered: false,
    envUpdated: false,
    patchPath: patch.path,
    message: `已移除 DeepSeek Harness 的 DashBear MCP 登记；共享的 ${TOKEN_ENV} 用户环境变量保留给其他客户端`,
    checkedAt: new Date().toISOString(),
  };
}

module.exports = {
  ENTRY_ID,
  SERVER_NAME,
  dshHome,
  inspectDshRegistration,
  patchPath,
  registerWithDsh,
  renderEntry,
  unregisterFromDsh,
};
