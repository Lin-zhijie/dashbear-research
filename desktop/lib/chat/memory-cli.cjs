const fs = require("node:fs/promises");
const path = require("node:path");
const { tempDir } = require("../../../packages/user-data/index.cjs");
const childProcess = require("node:child_process");
const transport = require("./transport.cjs");
const { prompts, memoryInput } = require("./memory-prompts.cjs");
const { runEnhancement, resetEnhancementSessions } = require("./memory-enhancement.cjs");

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
    const home = launch.env?.MINIMAX_DATA_DIR;
    if (!home || !path.isAbsolute(home)) throw hint("未取得 MiniMax Code 独立目录。");
    env.MINIMAX_DATA_DIR = env.MAVIS_DATA_DIR = home;
    if (["cn", "en"].includes(launch.env.MAVIS_REGION)) env.MAVIS_REGION = launch.env.MAVIS_REGION;
    env.MCODE_DISABLE_TELEMETRY = "1";
  }
  if (provider === "agy") env.AGY_CLI_DISABLE_AUTO_UPDATE = "true";
  return env;
}

function claudeArgs({ model, effort, kind }, prompt) {
  // --bare 会跳过订阅登录。safe-mode 保留认证；组织强制的托管策略仍由 CLI 执行。
  return [
    "--print", "--output-format", "json", "--safe-mode", "--restricted",
    "--tools", "", "--strict-mcp-config", "--disallowedTools", "mcp__*",
    "--permission-mode", "dontAsk", "--disable-slash-commands",
    "--settings", '{"disableAllHooks":true,"autoMemoryEnabled":false}',
    "--no-session-persistence", "--system-prompt-snapshot", "off", "--system-prompt", prompt,
    ...(model ? ["--model", model] : []),
    ...(kind === "dictation" || kind === "enhance" ? ["--max-turns", "1", "--thinking", "disabled", "--effort", "low"]
      : effort ? ["--effort", effort] : []),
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
  const extract = kind === "extract" || kind === "enhance";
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
    if (!text || !text.isWellFormed() || text.length > 500) invalid();
    // 联合请求不发送记忆库，命中已有条目时在本地消重，不为此重试整轮。
    if (kind === "enhance") {
      if (!require("./memory-maintenance.cjs").eligibleText(text)) invalid();
      if (known.has(text)) return null;
    } else if (known.has(text)) invalid();
    known.add(text);
    return { ...change, text };
  }).filter(Boolean);
}

// 部分客户端给 JSON 加上 Markdown 围栏。仅解开完整的单个围栏，仍由对应入口核对字段。
function parseProposal(output, kind) {
  if (kind === "dictation" || kind === "enhance") {
    const fenced = /^```(?:json)?[ \t]*\r?\n([\s\S]+)\r?\n```$/iu.exec(output.trim());
    if (fenced) output = fenced[1];
  }
  return JSON.parse(output);
}

function claudeProposal(output, kind) {
  try {
    const result = JSON.parse(output);
    if (result.type === "result" && result.subtype === "success" && result.is_error === false &&
        !result.permission_denials?.length && typeof result.result === "string") {
      return parseProposal(result.result, kind);
    }
  } catch {}
  invalid();
}

// 后台任务统一使用临时目录和受限会话。不同任务各自限定输入输出。
async function prepare(task, prompt) {
  const { provider, signal } = task;
  validateTarget({ provider, model: task.model ?? "", effort: task.effort ?? "" });
  signal?.throwIfAborted();
  const launch = await transport.invocation(provider, task.dir);
  if (!launch.file) throw Object.assign(hint("未找到所选后台 Agent，请检查本机安装路径。"), { unavailable: true });
  signal?.throwIfAborted();
  const cwd = await fs.mkdtemp(path.join(tempDir(), "dashbear-memory-"));
  try {
    const options = provider === "claude" ? { args: claudeArgs(task, prompt) }
      : provider === "codex" ? { args: ["-c", "features.apps=false", "-c", "features.plugins=false", "-c", "features.skill_mcp_dependency_install=false", "app-server", "--listen", "stdio://"] }
        : await require("./memory-acp.cjs").acpSpec({ task, cwd });
    const lightweight = task.kind === "dictation" || task.kind === "enhance";
    if (lightweight && provider === "codex") {
      const features = ["hooks", "shell_tool", "unified_exec", "multi_agent", "multi_agent_v2",
        "image_generation", "computer_use", "code_mode", "memories", "goals"];
      options.args.unshift(...features.flatMap(feature => ["-c", `features.${feature}=false`]));
    }
    const spec = {
      file: launch.file, args: [...(launch.prefix ?? []), ...options.args],
      env: { ...environment(cwd, provider, launch), ...options.env },
    };
    if (lightweight && provider === "claude") spec.env.MAX_THINKING_TOKENS = "0";
    return { spec, cwd };
  } catch (error) {
    await cleanup(cwd);
    throw error;
  }
}

const cleanup = cwd => fs.rm(cwd, { recursive: true, force: true, maxRetries: 3 });

async function openEnhancement(task, onFailure) {
  const prompt = prompts.enhance;
  const { spec, cwd } = await prepare(task, prompt);
  try {
    task.signal?.throwIfAborted();
    const client = require("./memory-rpc.cjs").openMemoryRpc({
      spec, cwd, prompt, onFailure, adapter: require("./memory-codex.cjs").codexMemory,
    });
    return { run: client.run, close: () => client.close().finally(() => cleanup(cwd)) };
  } catch (error) {
    await cleanup(cwd);
    throw error;
  }
}

async function isolatedProposal(task, prompt, input) {
  const { provider, signal } = task;
  const { spec, cwd } = await prepare(task, prompt);
  try {
    signal?.throwIfAborted();
    let proposal;
    if (provider === "claude") {
      proposal = claudeProposal(await execute(spec, cwd, input, signal), task.kind);
    } else {
      const adapter = provider === "codex" ? require("./memory-codex.cjs").codexMemory
        : require("./memory-acp.cjs").acpMemory;
      const output = await require("./memory-rpc.cjs").runMemoryRpc({
        spec, cwd, task, prompt, input, adapter,
      });
      try { proposal = parseProposal(output, task.kind); } catch { invalid(); }
    }
    signal?.throwIfAborted();
    return proposal;
  } finally {
    await cleanup(cwd);
  }
}

async function runMemoryCli(task) {
  if (task.kind === "enhance")
    return runEnhancement(task, { openEnhancement, isolatedProposal, validateChanges });
  return validateChanges(await isolatedProposal(task, prompts[task.kind], memoryInput(task)), task);
}

async function reviewIssues({ target, issues, dir, signal }) {
  const review = require("./background-review.cjs");
  const result = await isolatedProposal({ ...target, dir, signal, kind: "diagnose" }, review.prompt, review.input(issues));
  return review.decision(issues, result);
}

module.exports = { runMemoryCli, supportedMemoryProviders, reviewIssues, isolatedProposal, resetEnhancementSessions };
