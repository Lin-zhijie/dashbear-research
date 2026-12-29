// 会话、页面和重放共用一份公开投影。原始参数、协议元数据、媒体和推理不进入活动记录。
const secret = "〔已隐藏〕";

function protect(input) {
  // 工具活动只保留经过脱敏的公开内容。
  return String(input ?? "")
    .replace(/\0/g, "�")
    .replace(/-----BEGIN [\w ]*PRIVATE KEY-----[\s\S]*?-----END [\w ]*PRIVATE KEY-----/g, secret)
    .replace(/(data:[\w.+/-]+;base64,)[a-z0-9+/=]+/gi, "$1〔省略二进制〕")
    .replace(/(\b(?:Bearer|Basic)\s+)[a-z\d+/._~=-]{6,}/gi,"$1"+secret)
    .replace(/(\b(?:[\w]+_)?(?:api[-_]?key|x-api-key|access[-_]?token|refresh[-_]?token|auth[-_]?token|token|api[-_]?secret|secret[-_]?key|client[-_]?secret|password|passwd|authorization|cookie|set-cookie|nonce)\b\\?["']?[ \t]*[:=][ \t]*)(?!null\b|false\b|true\b)("(?:\\.|[^"\\\r\n])*"|'[^'\r\n]*'|\\"[^\r\n]*?\\"|[^\\\s"',&;}]+)/gi,
      (_,key,value)=>key+(value.startsWith('"') ? '"'+secret+'"' : secret))
    .replace(/\b(?:sk-(?:[a-z]+-)?|gh[pousr]_|github_pat_|AKIA|xox[baprs]-)[\w-]{12,}/gi, secret)
    .replace(/(https?:\/\/)[^/\s@]+:[^/\s@]+@/gi, "$1"+secret+"@");
}

const LIMIT = 2000;
const states = ["running", "completed", "failed", "declined", "cancelled", "unknown"];
const kinds = ["command", "file", "search", "mcp", "dynamic", "other"];
const hiddenInput = "涉及凭据或环境变量，已隐藏";

// 读取凭据文件、列举环境变量时，结果可能只有裸值，无法靠键名遮盖。
function sensitiveSource(text) {
  return typeof text === "string" && (text === hiddenInput ||
    /(?:^|[\s"'=\\/])(?:\.env(?:\.[\w-]+)*|\.npmrc|\.netrc|(?:auth|credentials|secrets)\.json|id_(?:rsa|ed25519))(?:$|[\s"';|&])/i.test(text) ||
    /\b(?:printenv\b|Get-ChildItem\s+(?:-Path\s+)?env:|(?:Get-Content|cat|type)\s+[\w\\/.:-]+\.pem\b)/i.test(text));
}

function clean(text, limit = LIMIT) {
  const value = String(text ?? "")
    .replace(/-----BEGIN [\w ]*PRIVATE KEY-----[\s\S]*?(?:-----END [\w ]*PRIVATE KEY-----|$)/g, "***")
    .replace(/(\b(?:set-cookie|cookie|authorization)\s*:\s*)[^\r\n]+/gi, "$1***")
    .replace(/([?&](?:sig(?:nature)?|key|code|auth|credential|x-amz-signature)=)[^&#\s]+/gi, "$1***")
    .replace(/(\b(?:Bearer|Basic)\s+)[^\s"',]+/gi, "$1***")
    .replace(/((?:--?|\/)(?:password|passwd|api[-_]?key|(?:access[-_]?)?token|secret|cookie|authorization)\s+)(?:"[^"\r\n]*"|'[^'\r\n]*'|\S+)/gi, "$1***")
    .replace(/(\b(?:[\w]+_)?(?:secret|password|passwd|api[_-]?key|token|cookie|credentials?|private[_-]?key|dashbear_role_key|access[_-]?key)\b["']?\s*[:=]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;&]+)/gi, "$1***");
  return protect(value).replaceAll("〔已隐藏〕", "***").slice(0, limit);
}

function statusOf(e, ended = false) {
  if (["declined", "rejected", "denied"].includes(e.status)) return "declined";
  if (["cancelled", "canceled", "interrupted", "aborted", "stopped"].includes(e.status)) return "cancelled";
  if (e.status === "unknown") return "unknown";
  if (e.error || e.success === false || (Number.isInteger(e.exitCode) && e.exitCode !== 0) ||
      ["failed", "error", "errored"].includes(e.status)) return "failed";
  if (e.status === "completed" || (!e.status && ended)) return "completed";
  return ended ? "unknown" : "running";
}

// 只允许这些字段落库，旧版消息读到页面时也走同一投影。
function publicTool(value) {
  const tool = {
    name: clean(value.name, 180) || "工具",
    status: states.includes(value.status) ? value.status : "unknown",
  };
  if (kinds.includes(value.kind)) tool.kind = value.kind;
  if (Number.isInteger(value.exitCode)) tool.exitCode = value.exitCode;
  if (Number.isFinite(value.durationMs) && value.durationMs >= 0) tool.durationMs = value.durationMs;
  if (["hidden", "empty", "truncated"].includes(value.outputState)) tool.outputState = value.outputState;
  if (sensitiveSource(value.input) || sensitiveSource(value.name) ||
      (typeof value.diff === "string" && sensitiveSource(value.diff.split("\n", 1)[0]))) {
    if (sensitiveSource(value.name)) tool.name = "工具调用";
    tool.input = hiddenInput;
    if (tool.status !== "running") tool.outputState = "hidden";
    return tool;
  }
  for (const key of ["server", "input", "error", "detail", "diff"]) {
    if (typeof value[key] !== "string" || !value[key].trim()) continue;
    // 旧记录的详情可能还没有经过公开字段筛选。
    const text = key === "detail" ? summary(value[key]) : clean(value[key], key === "server" ? 180 : LIMIT + 1);
    if (!text) {
      tool.outputState = "hidden";
      continue;
    }
    if (text.length > LIMIT) tool.outputState = "truncated";
    tool[key] = text.slice(0, LIMIT);
  }
  return tool;
}

function argumentsSummary(args) {
  if (typeof args === "string" && args.length <= 64000) {
    try { args = JSON.parse(args); } catch { return; }
  }
  if (!args || typeof args !== "object" || Array.isArray(args)) return;
  const fields = [];
  for (const key of ["runId", "topicId", "roleId", "action", "category", "entryId", "query", "pattern", "path",
    "file_path", "file", "url", "command", "limit", "offset", "sortBy", "direction", "view", "detail",
    "status", "runType", "mode", "patchId", "page", "pageSize"]) {
    const v = args[key];
    if (typeof v === "string" || typeof v === "boolean" || Number.isFinite(v)) fields.push(key + " = " + clean(v, 400));
    if (fields.length === 12) break;
  }
  return fields.join("\n") || undefined;
}

// 结构化正文也可能装在 text 里。按可解释的键取摘要，避免把整份指导、源文件或私有元数据展开。
function structured(data) {
  if (Array.isArray(data)) return "共 " + data.length + " 项";
  if (!data || typeof data !== "object") return "";
  const lines = [];
  function fields(obj, keys, prefix = "") {
    for (const key of keys) {
      if (lines.length >= 10) break;
      const value = obj?.[key];
      if (typeof value === "string" || typeof value === "boolean" || Number.isFinite(value))
        lines.push(prefix + key + " = " + clean(value, LIMIT + 1));
      else if (Array.isArray(value)) lines.push(prefix + key + " · " + value.length + " 项");
    }
  }
  fields(data.error, ["message", "reason", "code", "hint"], "error.");
  fields(data.error?.details, ["reason", "message", "code"], "error.details.");
  fields(data, ["error", "message", "reason", "summary", "code", "status", "ok", "success",
    "runId", "topicId", "title", "mode", "entryIndex", "count", "total", "runs", "items", "results"]);
  fields(data.run, ["title", "id", "lastActivityAt", "createdAt"], "run.");
  fields(data.stats, ["total", "recent"], "stats.");
  for (const key of ["topic", "patch", "entry"])
    fields(data[key], ["title", "id", "status"], key + ".");
  fields(data.progress, ["summary", "version", "runId"], "progress.");
  fields(data.receipt, ["version", "runId"], "receipt.");
  for (const key of ["progress", "mirror", "verification"])
    fields(data.receipt?.[key], ["status", "reason"], key + ".");
  if (Array.isArray(data.items))
    for (const item of data.items.slice(0, 3)) fields(item?.run, ["title", "id"], "run.");
  return lines.join("\n");
}

function summary(text) {
  if (typeof text !== "string" || !text.trim()) return "";
  if (/^\s*[[{]/.test(text)) {
    if (text.length > 256000) return "";
    try { return structured(JSON.parse(text)); } catch {
      if (/^\s*\{\s*"/.test(text)) return "";
    }
  }
  return clean(text.slice(0, 16000), LIMIT + 1);
}

function result(content, data, ended, error) {
  const lines = [];
  let hidden = false;
  if (typeof content === "string") content = [{ type: "text", text: content }];
  if (Array.isArray(content)) {
    for (const block of content.slice(0, 12)) {
      const text = ["text", "inputText"].includes(block?.type) ? block.text : undefined;
      const part = summary(text);
      if (part) lines.push(part);
      else if (typeof text !== "string" || text.trim()) hidden = true;
    }
  }
  // 适配器可同时返回简短文字和结构化错误，二者都要保留。
  if (data != null) {
    const fields = structured(data);
    if (fields && !lines.includes(fields)) lines.push(fields);
    else if (!fields && !lines.length) hidden = true;
  }
  const detail = lines.join("\n");
  const reason = typeof error === "string" ? summary(error)
    : error?.code != null || error?.reason || error?.details ? structured({ error }) : summary(error?.message);
  const output = {};
  if (detail) output.detail = detail;
  if (reason && reason !== detail) output.error = reason;
  if (content?.length > 12 || detail.length > LIMIT || reason.length > LIMIT || (detail && hidden))
    output.outputState = "truncated";
  else if (hidden) output.outputState = "hidden";
  else if (!reason && !detail && ended) output.outputState = "empty";
  return output;
}

function toolEvent(id, values) {
  const projected = publicTool(values);
  // 结果帧往往只有 ID，不能用兜底名覆盖起始帧。
  if (!values.name) delete projected.name;
  return { type: "tool", id, ...projected };
}

function codexTool(item, ended, files) {
  const status = statusOf(item, ended);
  const base = { status, durationMs: item.durationMs };
  switch (item.type) {
    case "commandExecution":
      return toolEvent(item.id, { ...base, kind: "command", name: "运行命令", input: item.command,
        exitCode: item.exitCode, ...result(item.aggregatedOutput, null, ended, item.error) });
    case "fileChange":
      return toolEvent(item.id, { ...base, kind: "file", name: "变更文件", input: files?.paths?.join("\n"),
        diff: files?.diff, error: item.error?.message,
        outputState: files?.hidden ? "hidden" : ended && !files?.diff ? "empty" : undefined });
    case "webSearch": {
      const action = item.action;
      const query = Array.isArray(action?.queries) && action.queries.length
        ? action.queries.slice(0, 8).join("\n") : action?.query || item.query;
      const name = action?.type === "openPage" ? "打开网页" : action?.type === "findInPage" ? "页内查找" : "搜索网页";
      return toolEvent(item.id, { ...base, name, kind: "search",
        input: [action?.pattern || query, action?.url].filter(Boolean).join("\n"),
        ...result(null, item.results, ended, item.error) });
    }
    case "mcpToolCall":
    case "dynamicToolCall": {
      const mcp = item.type === "mcpToolCall";
      const response = item.result;
      const output = result(mcp ? response?.content : item.contentItems ?? item.content_items,
        response?.structuredContent ?? response?.structured_content, ended, item.error ?? response?.error);
      // 上游也会把未展示、断连或过期的审批归为 user rejected。只有本机审批卡能证明用户选择。
      if (mcp && /user rejected MCP tool call/i.test([output.error, output.detail].join(" "))) {
        delete output.detail;
        output.error = "未获调用许可，请核对本轮审批记录。";
      }
      return toolEvent(item.id, { ...base, kind: mcp ? "mcp" : "dynamic", name: item.tool,
        server: mcp ? item.server : item.namespace, input: argumentsSummary(item.arguments), ...output,
        status: response?.isError || response?.is_error || response?.error ? "failed" : status });
    }
    default:
      return toolEvent(item.id, { ...base, kind: "other",
        name: item.type === "imageGeneration" ? "生成图片" : item.tool || item.type });
  }
}

function nativeInput(kind, args) {
  if (kind === "command") return args?.command || args?.cmd;
  if (kind === "file") return args?.file_path || args?.path;
  if (kind === "search") return args?.query || args?.pattern || args?.url;
  return argumentsSummary(args);
}

function acpTool(update) {
  const exitCode = update.exitCode ?? update.rawOutput?.exitCode;
  const status = statusOf({ ...update, exitCode, error: update.error ?? update.rawOutput?.error });
  const kind = ({ execute: "command", read: "file", edit: "file", delete: "file", move: "file",
    search: "search", fetch: "search" })[update.kind];
  const blocks = Array.isArray(update.content) ? update.content : [];
  const diff = blocks.find(b => b.type === "diff");
  return toolEvent(update.toolCallId, { status, kind, name: update.title, durationMs: update.durationMs, exitCode,
    input: nativeInput(kind, update.rawInput) || diff?.path || update.locations?.[0]?.path, diff: diff?.newText,
    ...result(blocks.filter(b => b.type === "content").map(b => b.content),
      update.rawOutput, status !== "running" && !diff, update.error ?? update.rawOutput?.error) });
}

function claudeTool(block) {
  if (block.type === "tool_result")
    return toolEvent(block.tool_use_id, { status: block.is_error ? "failed" : "completed",
      ...result(block.content, null, true) });
  const mcp = /^mcp__(.+?)__(.+)$/.exec(block.name);
  const kind = mcp ? "mcp" : ["Bash", "PowerShell"].includes(block.name) ? "command"
    : ["Write", "Edit", "Read", "MultiEdit", "NotebookEdit"].includes(block.name) ? "file"
    : ["WebSearch", "WebFetch", "Grep", "Glob"].includes(block.name) ? "search" : "other";
  return toolEvent(block.id, { kind, name: mcp?.[2] || block.name, server: mcp?.[1],
    input: nativeInput(kind, block.input), status: "running" });
}

module.exports = { clean, statusOf, publicTool, argumentsSummary, codexTool, claudeTool, acpTool };
