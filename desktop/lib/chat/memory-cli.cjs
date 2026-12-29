const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const childProcess = require("node:child_process");
const transport = require("./transport.cjs");
const { prompts, memoryInput } = require("./memory-prompts.cjs");

const { supportedMemoryProviders, validateTarget, hint } = require("./memory-targets.cjs");

function environment(cwd, provider, launch) {
  // 允许本地 CLI 使用自己的登录态，不继承聊天会话、API 密钥、代理、模型路由或脚本注入变量。
  const env = { TMPDIR: cwd, TEMP: cwd, TMP: cwd, DISABLE_AUTOUPDATER: "1", DISABLE_TELEMETRY: "1" };
  for (const key of [
    "PATH", "HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "SystemRoot", "ProgramFiles",
    "LANG", "LC_ALL", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS", "XDG_CONFIG_HOME", "XDG_DATA_HOME",
    "ComSpec", "PATHEXT", "WINDIR",
  ]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  // 只保留当前客户端的本地登录目录；DSH 桌面发行包需要以 Node 方式运行。
  if (provider === "codex" && path.isAbsolute(process.env.CODEX_HOME || "")) env.CODEX_HOME = process.env.CODEX_HOME;
  if (provider === "dsh") {
    if (launch.env?.ELECTRON_RUN_AS_NODE === "1") env.ELECTRON_RUN_AS_NODE = "1";
    if (path.isAbsolute(process.env.DSH_HOME || "")) env.DSH_HOME = process.env.DSH_HOME;
    env.DSH_PERMISSION_MODE = "read-only";
  }
  if (provider === "mcode") {
    if (path.isAbsolute(process.env.MINIMAX_DATA_DIR || "")) env.MINIMAX_DATA_DIR = process.env.MINIMAX_DATA_DIR;
    env.MCODE_DISABLE_TELEMETRY = "1";
  }
  if (provider === "agy") env.AGY_CLI_DISABLE_AUTO_UPDATE = "true";
  return env;
}

function claudeArgs({ model, effort, kind }) {
  // --bare 会跳过订阅登录。safe-mode 保留认证；组织强制的托管策略仍由 CLI 执行。
  return [
    "--print", "--output-format", "json", "--safe-mode", "--restricted",
    "--tools", "", "--strict-mcp-config", "--disallowedTools", "mcp__*",
    "--permission-mode", "dontAsk", "--disable-slash-commands",
    "--settings", '{"disableAllHooks":true,"autoMemoryEnabled":false}',
    "--no-session-persistence", "--system-prompt-snapshot", "off", "--system-prompt", prompts[kind],
    ...(model ? ["--model", model] : []),
    ...(effort ? ["--effort", effort] : []),
  ];
}

function execute({ file, args, env }, cwd, input, signal) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const child = childProcess.spawn(file, args, {
      cwd, env, windowsHide: true, shell: false,
      detached: process.platform !== "win32", stdio: ["pipe", "pipe", "ignore"],
    });
    const chunks = [];
    let size = 0, done = false;
    const abort = () => finish(hint("记忆任务已取消"));
    const timer = setTimeout(() => finish(hint("记忆任务超时")), 90_000);
    function finish(error) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      child.stdout.destroy();
      child.stdin.destroy();
      if (error) {
        transport.terminate(child).catch(() => {}).finally(() => reject(error));
      } else {
        resolve(Buffer.concat(chunks).toString("utf8"));
      }
    }
    child.on("error", () => finish(hint("无法启动记忆 CLI")));
    child.stdin.on("error", () => finish(hint("记忆 CLI 未接收输入，请检查版本及登录状态")));
    child.stdout.on("error", () => finish(hint("无法读取记忆提案")));
    child.stdout.on("data", chunk => {
      size += chunk.length;
      if (size > 512 * 1024) finish(hint("记忆提案超出大小限制"));
      else chunks.push(chunk);
    });
    child.once("close", code => finish(code === 0 ? null : hint("记忆 CLI 失败，请检查版本、登录状态和模型")));
    signal?.addEventListener("abort", abort, { once: true });
    child.stdin.end(input);
  });
}

function invalid() {
  throw hint("记忆提案格式、来源或保护范围不符，未应用任何改动。");
}

function exact(value, keys) {
  return value && typeof value === "object" && Object.keys(value).length === keys.length &&
    keys.every(key => Object.hasOwn(value, key));
}

function validateChanges(proposal, { kind, items, turns = [] }) {
  const extract = kind === "extract";
  if (!exact(proposal, ["changes"]) || !Array.isArray(proposal.changes) ||
      proposal.changes.length > (extract ? 12 : 200)) invalid();
  const ids = new Set(turns.map(turn => turn.id));
  const editable = new Set(items.filter(item => item.starred === false && !item.archived && !item.manual).map(item => item.id));
  const known = new Set(items.map(item => item.text.trim()));
  return proposal.changes.map(change => {
    if (extract) {
      if (!exact(change, ["op", "text", "ref"]) || change.op !== "add" || !ids.has(change.ref)) invalid();
    } else {
      const archive = change?.op === "archive";
      if (!exact(change, archive ? ["op", "id"] : ["op", "id", "text"]) ||
          !editable.has(change.id) || (!archive && change.op !== "edit")) invalid();
      editable.delete(change.id);
      if (archive) return change;
    }
    if (typeof change.text !== "string" || /[\p{Cc}\u2028\u2029]/u.test(change.text)) invalid();
    const text = change.text.trim();
    if (!text || !text.isWellFormed() || text.length > 500 || known.has(text)) invalid();
    known.add(text);
    return { ...change, text };
  });
}

function claudeProposal(output) {
  try {
    const result = JSON.parse(output);
    if (result.type === "result" && result.subtype === "success" && result.is_error === false &&
        !result.permission_denials?.length && typeof result.result === "string") {
      return JSON.parse(result.result);
    }
  } catch {}
  invalid();
}

async function runMemoryCli(task) {
  const { provider, kind, signal } = task;
  validateTarget({ provider, model: task.model ?? "", effort: task.effort ?? "" });
  signal?.throwIfAborted();
  const input = memoryInput(task);
  const launch = await transport.invocation(provider, task.dir);
  if (!launch.file) throw hint("未找到所选后台 Agent，请检查本机安装路径。");
  signal?.throwIfAborted();
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "dashbear-memory-"));
  try {
    const options = provider === "claude" ? { args: claudeArgs(task) }
      : provider === "codex" ? { args: ["app-server", "--listen", "stdio://"] }
        : await require("./memory-acp.cjs").acpSpec({ task, cwd });
    const spec = {
      file: launch.file, args: [...(launch.prefix ?? []), ...options.args],
      env: { ...environment(cwd, provider, launch), ...options.env },
    };
    let proposal;
    if (provider === "claude") {
      proposal = claudeProposal(await execute(spec, cwd, input, signal));
    } else {
      const adapter = provider === "codex" ? require("./memory-codex.cjs").codexMemory
        : require("./memory-acp.cjs").acpMemory;
      const output = await require("./memory-rpc.cjs").runMemoryRpc({
        spec, cwd, task, prompt: prompts[kind], input, adapter,
      });
      try { proposal = JSON.parse(output); } catch { invalid(); }
    }
    signal?.throwIfAborted();
    return validateChanges(proposal, task);
  } finally {
    await fs.rm(cwd, { recursive: true, force: true, maxRetries: 3 });
  }
}

module.exports = { runMemoryCli, supportedMemoryProviders };
