// 本机可执行程序与按行 JSON-RPC。绝不经 shell 拼接用户文本，也不继承桌面专用启动参数。
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const { spawn, execFile } = require("node:child_process");
const { nativeCodex, storeCodex } = require("../codex-cli.cjs");
const providers = ["codex", "claude", "agy", "mcode", "dsh", "opencode"];
const win = process.platform === "win32";
function resolveSystemNode(cmdFile) {
  const dirs = [
    ...(cmdFile ? [path.dirname(cmdFile)] : []),
    ...(process.env.PATH || "").split(path.delimiter),
    process.env.NVM_SYMLINK,
    process.env.VOLTA_HOME && path.join(process.env.VOLTA_HOME, "bin"),
    process.env.FNM_MULTISHELL_PATH,
    process.env.ProgramFiles && path.join(process.env.ProgramFiles, "nodejs"),
    process.env["ProgramFiles(x86)"] && path.join(process.env["ProgramFiles(x86)"], "nodejs"),
    path.join(os.homedir(), ".nvm/current/bin"),
    path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData/Local"), "Programs/nodejs"),
  ].filter((d) => d && path.isAbsolute(d));
  const exe = win ? "node.exe" : "node";
  for (const d of dirs) {
    const candidate = path.join(d, exe);
    if (fs.existsSync(candidate)) {
      try {
        if (fs.statSync(candidate).isFile()) return candidate;
      } catch {}
    }
  }
  return process.versions?.electron ? undefined : process.execPath;
}
function resolveMcodeCli(cmdFile) {
  const base = path.dirname(cmdFile);
  for (const rel of ["node_modules/@minimax-ai/code/cli.js", "node_modules/@minimax-ai/code/dist/cli.js"]) {
    const full = path.join(base, rel);
    if (fs.existsSync(full)) return full;
  }
  try {
    const body = fs.readFileSync(cmdFile, "utf8");
    const match = body.match(/%dp0%[\\/]([^"\r\n]+\.(?:m?js|cjs))/i);
    if (match) {
      const full = path.join(base, match[1]);
      if (fs.existsSync(full)) return full;
    }
  } catch {}
  return undefined;
}
function env() {
  const out = { ...process.env, AGY_CLI_DISABLE_AUTO_UPDATE: "true" };
  for (const k of Object.keys(out))
    if (/^(ELECTRON_RUN_AS_NODE|NODE_CHANNEL_|NODE_OPTIONS|V8_COMPILE_CACHE|DASHBEAR_.*TOKEN|FOLIO_.*TOKEN|CLAUDECODE)/i.test(k))
      delete out[k];
  return out;
}
// A desktop process may predate a CLI installation. Refresh the user's Windows
// PATH once per scan, keeping the same lookup for probes and actual launches.
let extraPath = [];
async function refreshSearchPath() {
  if (!win) return;
  const raw = await require("../workbench-tools.cjs").powershell(
    "[Environment]::GetEnvironmentVariable('Path','User')+';'+[Environment]::GetEnvironmentVariable('Path','Machine')",
    { timeout: 2500 },
  ).catch(() => "");
  if (raw) extraPath = raw.split(path.delimiter);
}
function claudeScript(shim) {
  return path.join(path.dirname(shim), "node_modules/@anthropic-ai/claude-code/cli.js");
}
async function binary(provider) {
  if (!providers.includes(provider)) throw Error("未知 CLI");
  const home = os.homedir(),
    local = process.env.LOCALAPPDATA || path.join(home, "AppData/Local");
  const dirs = [
    ...(process.env.PATH || "").split(path.delimiter),
    ...extraPath,
    path.join(local, "Microsoft/WinGet/Links"),
    path.join(local, "Programs/Claude"),
    path.join(home, ".npm-global/bin"),
    path.join(home, ".bun/bin"),
    ...(!win ? ["/usr/local/bin", "/opt/homebrew/bin", "/usr/bin"] : []),
    path.join(home, ".local/bin"),
    path.join(home, ".opencode/bin"),
    path.join(home, ".dsh/bin"),
    path.join(local, "agy/bin"),
    path.join(home, "AppData/Roaming/npm"),
    path.join(home, ".cargo/bin"),
  ];
  const candidates = dirs
    .filter((d) => path.isAbsolute(d) && !d.startsWith("\\\\"))
    .flatMap((d) =>
      win ? [path.join(d, provider + ".exe"), path.join(d, provider + ".cmd")] : [path.join(d, provider)],
    );
  if (provider === "codex" && path.isAbsolute(process.env.DASHBEAR_CODEX_EXE || "")) candidates.unshift(process.env.DASHBEAR_CODEX_EXE);
  for (let file of new Set(candidates)) {
    if (!fs.existsSync(file)) continue;
    if (provider === "codex") file = await nativeCodex(file);
    if (win && provider === "opencode" && file?.endsWith(".cmd"))
      file = path.join(
        path.dirname(file),
        "node_modules/opencode-ai/node_modules/opencode-windows-" + process.arch + "/bin/opencode.exe",
      );
    if (win && provider === "claude" && file?.endsWith(".cmd")) {
      if (fs.existsSync(claudeScript(file)) && resolveSystemNode(file)) return file;
    }
    if (win && provider === "mcode" && file?.endsWith(".cmd")) {
      if (resolveMcodeCli(file)) return file;
    }
    if (!file || (win && !/\.exe$/i.test(file))) continue;
    try {
      fs.accessSync(file, fs.constants.X_OK);
      if (fs.statSync(file).isFile()) return file;
    } catch {}
  }
  if (win && provider === "codex")
    return storeCodex(require("../workbench-tools.cjs").powershell).catch(() => undefined);
}
// Windows 桌面版只附带 dsh.cmd。固定参数直启它指向的 Node 入口，避免通过 cmd 转义聊天内容。
async function invocation(provider, dir) {
  const file = await binary(provider),
    childEnv = env();
  if (provider === "claude" && win && file?.endsWith(".cmd")) {
    return { file: resolveSystemNode(file), env: childEnv, prefix: [claudeScript(file)] };
  }
  if (provider === "mcode" && file) require("./mcode-home.cjs").isolateMcode(childEnv, dir);
  if (provider === "mcode" && win && file?.endsWith(".cmd")) {
    const cliJs = resolveMcodeCli(file);
    if (cliJs) {
      // MiniMax Code 依赖原生 better-sqlite3（按系统 Node ABI 编译），必须使用系统 node.exe；
      // 找不到系统 Node 时明确报错，绝不静默降级到 ABI 不兼容的 Electron 进程。
      const sysNode = resolveSystemNode(file);
      if (!sysNode) throw Error("未找到系统 Node.js，无法启动 MiniMax Code（请确认 node 已安装并在 PATH 中）");
      return { file: sysNode, env: childEnv, prefix: [cliJs] };
    }
  }
  if (provider === "dsh") {
    delete childEnv.DSH_PERMISSION_MODE;
    if (!file && win) {
      for (const base of [
        path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData/Local"), "Programs"),
        process.env.ProgramFiles,
      ].filter(Boolean)) {
        const root = path.join(base, "DeepSeek Harness"),
          exe = path.join(root, "DeepSeek Harness.exe");
        const shim = path.join(root, "resources/runtime/cli/bin/dsh.cmd");
        if (!fs.existsSync(exe) || !fs.existsSync(shim)) continue;
        const command = fs.readFileSync(shim, "utf8").replaceAll("\\", "/");
        if (
          !command.includes("@deepseek-ai/dsh-desktop-host/lib/cli.js") ||
          !command.includes("ELECTRON_RUN_AS_NODE=1")
        )
          continue;
        return {
          file: exe,
          env: { ...childEnv, ELECTRON_RUN_AS_NODE: "1" },
          prefix: [
            "--expose-internals",
            path.join(root, "resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js"),
          ],
        };
      }
    }
  }
  return { file, env: childEnv, prefix: [] };
}
async function listProviders(dir) {
  await refreshSearchPath();
  return Promise.all(
    providers.map(async (provider) => {
      const { file, prefix, env: childEnv } = await invocation(provider, dir).catch(() => ({}));
      if (!file) return { provider, available: false };
      return new Promise((resolve) =>
        execFile(
          file,
          [...prefix, "--version"],
          { timeout: 6000, windowsHide: true, env: childEnv },
          (e, out, err) => {
            const version = !e && (out.trim() || err.trim()).split(/\r?\n/)[0].slice(0, 100);
            resolve({ provider, available: Boolean(version), version: version || undefined });
          },
        ),
      );
    }),
  );
}
// 仅使用宿主核对过的目录。原生会话始终保留自己的 cwd，额外目录沿用客户端的授权方式。
const runRoots = (g) => (g.runs || []).map((run) => run.directoryPath);
const artifactRoots = (g) => (g.artifacts || []).map((item) => item.directoryPath);
function additionalDirectories({ cwd, guidance: g, discovery }) {
  if (discovery || !g) return [];
  return [...new Set([g.topicRoot, g.residentRoot, ...runRoots(g), ...artifactRoots(g)])]
    .filter((dir) => dir && path.isAbsolute(dir) && dir !== cwd);
}
async function launch(session, dir) {
  const { provider } = session,
    spec = await invocation(provider, dir),
    file = spec.file;
  if (!file) throw Error(provider + " 未找到可运行的 CLI，请在「Agent 管理」重新检测");
  if (provider === "codex") require("./codex-home.cjs").isolateCodex(spec, dir);
  const args = [];
  if (session.guidance && !session.discovery) {
    // 不让外部客户端原有的内核连接、工作路径或上次委托影响本次会话。
    const id = session.guidance.id;
    const override = "DASHBEAR_" + id.toUpperCase().replaceAll("-", "_") + "_GUIDANCE_OVERRIDES_PATH";
    for (const key of Object.keys(spec.env)) {
      if (key.toUpperCase() === override) continue;
      if (/^(DASHBEAR_|CODEX_THREAD_ID$|OLDPWD$)/i.test(key)) delete spec.env[key];
    }
    spec.env.PWD = session.cwd;
    if (!["core", "general"].includes(id)) {
      const { topicRoot, residentRoot } = session.guidance;
      spec.env.DASHBEAR_EXPERT_ROOT = session.cwd;
      spec.env.DASHBEAR_EXPERT_PLUGIN = id;
      if (topicRoot) spec.env.DASHBEAR_EXPERT_TOPIC_ROOT = topicRoot;
      if (residentRoot) spec.env.DASHBEAR_EXPERT_RESIDENT_ROOT = residentRoot;
      spec.env.DASHBEAR_EXPERT_RUN_ROOTS = JSON.stringify(runRoots(session.guidance));
      const aRoots = artifactRoots(session.guidance);
      if (aRoots.length) spec.env.DASHBEAR_EXPERT_ARTIFACT_ROOTS = JSON.stringify(aRoots);
    }
  }
  return { ...spec, args };
}
function timeout(work, ms = 18000) {
  let timer;
  return Promise.race([
    work,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error("CLI 响应超时")), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}
// 仅终止本次启动的子进程组，先给协议退出时间，再回收仍存活的树。
async function terminate(child) {
  if (!child?.pid || child.exitCode !== null || child.signalCode) return;
  const exited = new Promise((resolve) => child.once("exit", resolve));
  child.stdin?.end();
  if (
    await timeout(
      exited.then(() => true),
      500,
    ).catch(() => false)
  )
    return;
  if (win)
    await new Promise((resolve) =>
      execFile(
        "taskkill.exe",
        ["/T", "/F", "/PID", String(child.pid)],
        { windowsHide: true, timeout: 2500 },
        resolve,
      ),
    );
  else {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      child.kill("SIGKILL");
    }
  }
  if (child.exitCode === null && !child.signalCode) child.kill();
  await timeout(exited, 500).catch(() => {});
}
function sanitizeDiag(raw) {
  return String(raw || "")
    .replace(/[\r\n]+/g, " ")
    .replace(/(bearer\s+|sk-|ark-|token[=:]\s*|api[_-]?key[=:]\s*)[^\s"',;]+/gi, "$1***")
    .trim()
    .slice(0, 260);
}
function rpcErrorDetail(err, stderrTail) {
  const base = err?.message || "CLI 请求失败";
  const data = err?.data;
  const extra =
    typeof data === "string"
      ? data
      : typeof data?.message === "string"
        ? data.message
        : typeof data?.details === "string"
          ? data.details
          : "";
  const isGeneric = /^(internal error|server error|unknown error)$/i.test(String(base).trim());
  if (extra && !base.includes(extra)) return `${base}: ${sanitizeDiag(extra)}`;
  if (isGeneric && stderrTail) {
    const lastLine = stderrTail
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .pop();
    if (lastLine) return `${base} (${sanitizeDiag(lastLine)})`;
  }
  return base;
}
function connect({ file, args, env, maxOutputBytes }, cwd, onFrame, onExit) {
  const child = spawn(file, args, {
    cwd,
    env,
    windowsHide: true,
    detached: !win,
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stderrTail = "";
  child.stderr?.on("data", (chunk) => {
    stderrTail = (stderrTail + chunk.toString("utf8")).slice(-2048);
  });
  child.stderr?.on("error", () => {});
  const pending = new Map();
  let next = 0,
    closed = false;
  function end(error) {
    if (closed) return;
    closed = true;
    for (const waiter of pending.values()) waiter.reject(error);
    pending.clear();
    onExit(error);
  }
  child.once("error", end);
  child.once("close", (code) => {
    const lastErr = stderrTail
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .pop();
    end(Error("CLI 已退出 (" + code + ")" + (lastErr ? " · " + sanitizeDiag(lastErr) : "")));
  });
  child.stdin.on("error", end);
  child.stdout.on("error", end);
  // 一次性后台任务可限制整次响应，避免客户端在第一行换行前占满内存。交互会话不计量。
  if (maxOutputBytes) {
    let size = 0;
    child.stdout.on("data", chunk => {
      size += chunk.length;
      if (size > maxOutputBytes && !closed) {
        child.stdout.pause();
        end(Error("CLI 响应超出大小限制"));
      }
    });
  }
  const lines = require("node:readline").createInterface({ input: child.stdout, crlfDelay: Infinity });
  lines.on("line", (line) => {
    if (closed || !line.trim()) return;
    try {
      const frame = JSON.parse(line);
      if (frame.method) return onFrame(frame);
      const waiter = pending.get(frame.id);
      if (waiter)
        frame.error
          ? waiter.reject(
              Object.assign(Error(rpcErrorDetail(frame.error, stderrTail)), {
                code: frame.error.code,
                codexErrorInfo: frame.error.data?.codexErrorInfo,
              }),
            )
          : waiter.resolve(frame.result);
    } catch (error) {
      end(error);
    }
  });
  function send(body) {
    if (closed) throw Error("连接已关闭");
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...body }) + "\n");
  }
  return {
    notify: (method, params) => send({ method, params }),
    answer: (id, result, error) => send(error ? { id, error } : { id, result }),
    call(method, params, ms = 18000) {
      const id = ++next;
      const result = new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        send({ id, method, params });
      });
      return (ms ? timeout(result, ms) : result).finally(() => pending.delete(id));
    },
    close() {
      end(Error("会话已关闭"));
      lines.close();
      // 包装进程已退出后，继承管道的后代仍可能让本机宿主悬挂。只释放本连接的流。
      return terminate(child).finally(() => {
        child.stdin?.destroy();
        child.stdout?.destroy();
        child.stderr?.destroy();
      });
    },
  };
}
module.exports = {
  providers,
  binary,
  invocation,
  listProviders,
  launch,
  connect,
  timeout,
  terminate,
  additionalDirectories,
  rpcErrorDetail,
};
