const { execFileSync } = require("node:child_process");
const { existsSync } = require("node:fs");
const path = require("node:path");
const { getRuntimeCredentials } = require("./config.cjs");
const { probeMcpReadiness } = require("./mcp-readiness.cjs");
const { run } = require("./command-runner.cjs");
const { TOKEN_ENV, ensurePersistentToken } = require("./agent-token-env.cjs");

const SERVER_NAME = "dashbear-research";
let resolvedCodexInvocation;

/**
 * Resolve a spawnable Codex CLI on Windows.
 *
 * An Electron process may receive a different PATH from an interactive shell.
 * Prefer the executable reported by the absolute `where.exe`, then the npm
 * command shim through cmd.exe. A failed lookup is not cached.
 */
function resolveCodexInvocation() {
  if (resolvedCodexInvocation && existsSync(resolvedCodexInvocation.path)) return resolvedCodexInvocation;
  if (process.env.DASHBEAR_CODEX_EXE) {
    resolvedCodexInvocation = /\.cmd$/i.test(process.env.DASHBEAR_CODEX_EXE)
      ? { kind: "cmd", path: process.env.DASHBEAR_CODEX_EXE }
      : { kind: "exe", path: process.env.DASHBEAR_CODEX_EXE };
    return resolvedCodexInvocation;
  }
  if (process.platform === "win32") {
    const whereExecutable = path.join(
      process.env.SystemRoot ?? "C:\\Windows",
      "System32",
      "where.exe",
    );
    try {
      const matches = execFileSync(whereExecutable, ["codex"], {
        encoding: "utf8",
        windowsHide: true,
        timeout: 2_000,
      }).split(/\r?\n/).map(value => value.trim()).filter(Boolean);
      const executable = matches.find(value => /\.exe$/i.test(value));
      if (executable !== undefined && existsSync(executable)) {
        resolvedCodexInvocation = { kind: "exe", path: executable };
        return resolvedCodexInvocation;
      }
    } catch {
      // Fall through to the npm command shim.
    }
    const npmNativeExecutable = path.join(
      process.env.APPDATA ?? "",
      "npm",
      "node_modules",
      "@openai",
      "codex",
      "node_modules",
      "@openai",
      "codex-win32-x64",
      "vendor",
      "x86_64-pc-windows-msvc",
      "bin",
      "codex.exe",
    );
    if (existsSync(npmNativeExecutable)) {
      resolvedCodexInvocation = { kind: "exe", path: npmNativeExecutable };
      return resolvedCodexInvocation;
    }
    const npmShim = path.join(process.env.APPDATA ?? "", "npm", "codex.cmd");
    if (existsSync(npmShim)) {
      resolvedCodexInvocation = { kind: "cmd", path: npmShim };
      return resolvedCodexInvocation;
    }
    throw new Error("未找到 Codex CLI：where.exe、WindowsApps 别名和 npm codex.cmd 均不可用");
  }
  resolvedCodexInvocation = { kind: "exe", path: "codex" };
  return resolvedCodexInvocation;
}

function runCodex(args, options = {}) {
  const invocation = resolveCodexInvocation();
  if (invocation.kind === "exe") return run(invocation.path, args, options);
  const quote = value => `"${String(value).replaceAll('"', '""')}"`;
  const commandLine = `call "${invocation.path.replaceAll('"', '""')}" ${args.map(quote).join(" ")}`;
  return run(process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", commandLine], {
    ...options,
    windowsVerbatimArguments: true,
  });
}

function registrationCredentials() {
  return getRuntimeCredentials({ agentOnly: true });
}

async function inspectCodexRegistration(projectRoot, credentials = undefined) {
  credentials ??= await registrationCredentials();
  const existing = await runCodex(["mcp", "get", SERVER_NAME], {
    cwd: projectRoot,
  });
  const registered =
    existing.code === 0 && !/^\s*enabled:\s*false\s*$/m.test(existing.stdout) &&
    existing.stdout.split(/\r?\n/).some(line => line.trim() === `url: ${credentials.endpoint}`) &&
    existing.stdout.split(/\r?\n/).some(line => line.trim() === `bearer_token_env_var: ${TOKEN_ENV}`);
  const absent = existing.code !== 0 && /no mcp server named|server [^\n]*(?:not found|does not exist)/i.test(existing.stderr + existing.stdout);
  const blocked = registered || absent ? undefined : existing.code === 0
    ? "Codex 已有同名服务，地址、启用状态或认证配置不同。请先在 Codex 中核对。"
    : "无法通过 Codex CLI 读取配置，请确认命令可用后重新检测。";
  const connectivity = credentials.connectivity ?? await probeMcpReadiness(credentials.endpoint, credentials.token);
  return {
    registered, blocked,
    ready: connectivity.ready,
    connectivity,
    ok: registered && connectivity.ready,
    endpoint: credentials.endpoint,
    message: registered
      ? connectivity.ready
        ? `Codex MCP 已注册；独立探测握手、工具发现及调用成功（${connectivity.protocolVersion}，${connectivity.toolCount} 个工具）；当前会话加载状态待客户端确认`
        : `Codex MCP 已注册；协议探测失败：${connectivity.stage}，${connectivity.message}`
      : existing.code === 0
        ? "Codex MCP 未注册或配置不一致"
        : existing.stderr.trim() || existing.stdout.trim() || "无法执行 Codex CLI",
    checkedAt: new Date().toISOString(),
  };
}

async function registerWithCodex(projectRoot) {
  const credentials = await registrationCredentials();
  const existing = await inspectCodexRegistration(projectRoot, credentials);
  if (existing.blocked) throw Error(existing.blocked);
  const tokenResult = await ensurePersistentToken(credentials.token);
  const alreadyRegistered = existing.registered;
  let verified = existing;
  if (!alreadyRegistered) {
    const added = await runCodex([
      "mcp",
      "add",
      SERVER_NAME,
      "--url",
      credentials.endpoint,
      "--bearer-token-env-var",
      TOKEN_ENV,
    ], {
      cwd: projectRoot,
    });
    if (added.code !== 0) {
      return {
        ok: false,
        registered: false,
        envUpdated: tokenResult.ok,
        endpoint: credentials.endpoint,
        message: added.stderr.trim() || added.stdout.trim() || "Codex MCP 注册失败",
        checkedAt: new Date().toISOString(),
      };
    }
    verified = await inspectCodexRegistration(projectRoot, credentials);
    if (!verified.registered) {
      return {
        ok: false,
        registered: false,
        envUpdated: tokenResult.ok,
        endpoint: credentials.endpoint,
        message: verified.message,
        checkedAt: new Date().toISOString(),
      };
    }
  }
  return {
    ...verified,
    ok: tokenResult.ok && verified.ready,
    registered: true,
    envUpdated: tokenResult.ok,
    endpoint: credentials.endpoint,
    message: `${verified.message}${tokenResult.ok ? "" : "；用户环境变量更新失败"}`,
    checkedAt: new Date().toISOString(),
  };
}

async function unregisterFromCodex(projectRoot) {
  const before = await inspectCodexRegistration(projectRoot);
  if (before.blocked) throw Error(before.blocked);
  if (!before.registered) return { ...before, ok: true };
  const removed = await runCodex(["mcp", "remove", SERVER_NAME], { cwd: projectRoot });
  if (removed.code !== 0) throw Error("Codex CLI 未能移除登记，请重新检测。");
  const actual = await inspectCodexRegistration(projectRoot);
  return { ...actual, ok: !actual.registered && !actual.blocked, envUpdated: false };
}

module.exports = {
  inspectCodexRegistration,
  registerWithCodex,
  unregisterFromCodex,
};