// 本机可执行程序与按行 JSON-RPC。绝不经 shell 拼接用户文本，也不继承桌面专用启动参数。
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const { spawn, execFile } = require("node:child_process");
const { nativeCodex, storeCodex } = require("../codex-cli.cjs");
const { makeProviders, sessionRoute } = require("../workbench-providers.cjs");
const providers = ["codex", "claude", "agy", "dsh", "opencode"];
const win = process.platform === "win32";
function env() {
  const out = { ...process.env, AGY_CLI_DISABLE_AUTO_UPDATE: "true" };
  for (const k of Object.keys(out))
    if (/^(ELECTRON_RUN_AS_NODE|NODE_CHANNEL_|DASHBEAR_.*TOKEN|CLAUDECODE)/i.test(k)) delete out[k];
  return out;
}
async function binary(provider, dir) {
  if (!providers.includes(provider)) throw Error("未知 CLI");
  let picks = {};
  try {
    picks = JSON.parse(fs.readFileSync(path.join(dir, "tools.json"), "utf8"));
  } catch {}
  const home = os.homedir(),
    local = process.env.LOCALAPPDATA || path.join(home, "AppData/Local");
  const dirs = [
    ...process.env.PATH.split(path.delimiter),
    path.join(home, ".local/bin"),
    path.join(home, ".opencode/bin"),
    path.join(home, ".dsh/bin"),
    path.join(local, "agy/bin"),
    path.join(home, "AppData/Roaming/npm"),
    path.join(home, ".cargo/bin"),
  ];
  const candidates = dirs
    .filter((d) => path.isAbsolute(d))
    .flatMap((d) =>
      win ? [path.join(d, provider + ".exe"), path.join(d, provider + ".cmd")] : [path.join(d, provider)],
    );
  if (picks[provider] && path.isAbsolute(picks[provider])) candidates.unshift(picks[provider]);
  for (let file of candidates) {
    if (!fs.existsSync(file)) continue;
    if (provider === "codex") file = await nativeCodex(file);
    if (win && provider === "opencode" && file?.endsWith(".cmd"))
      file = path.join(
        path.dirname(file),
        "node_modules/opencode-ai/node_modules/opencode-windows-" + process.arch + "/bin/opencode.exe",
      );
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
  const file = await binary(provider, dir),
    childEnv = env();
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
  return Promise.all(
    providers.map(async (provider) => {
      const { file, prefix, env: childEnv } = await invocation(provider, dir);
      if (!file) return { provider, available: false };
      return new Promise((resolve) =>
        execFile(
          file,
          [...prefix, "--version"],
          { timeout: 6000, windowsHide: true, env: childEnv },
          (e, out) =>
            resolve({
              provider,
              available: !e,
              version: e ? undefined : out.trim().split(/\r?\n/)[0].slice(0, 100),
            }),
        ),
      );
    }),
  );
}
// 只读取已有供应商的公开目录，秘密沿用本机凭据助手。
async function profiles(dir) {
  return (await makeProviders(dir, null)("list", {})).items;
}
// 仅使用宿主核对过的目录。原生会话始终保留自己的 cwd，额外目录沿用客户端的授权方式。
const runRoots = (g) => (g.runs || []).map((run) => run.directoryPath);
function additionalDirectories({ cwd, guidance: g, discovery }) {
  if (discovery || !g) return [];
  return [...new Set([g.topicRoot, g.residentRoot, ...runRoots(g)])]
    .filter((dir) => dir && path.isAbsolute(dir) && dir !== cwd);
}
async function launch(session, dir) {
  const { provider, profileId, model } = session,
    spec = await invocation(provider, dir),
    file = spec.file;
  if (!file) throw Error(provider + " 未找到原生可执行程序，请检查安装或使用传统终端");
  const args = profileId ? await sessionRoute(dir, provider, await profiles(dir), profileId, model) : [];
  if (session.guidance && !session.discovery) {
    // 不让外部客户端原有的内核连接、工作路径或上次委托影响本次会话。
    const id = session.guidance.id;
    const override = "DASHBEAR_" + id.toUpperCase().replaceAll("-", "_") + "_GUIDANCE_OVERRIDES_PATH";
    for (const key of Object.keys(spec.env)) {
      // Bot 的主干 CLI 必须跟随同一个内核实例，尤其在指定独立配置时。
      if (id === "core" && /^DASHBEAR_KERNEL_CONFIG$/i.test(key)) continue;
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
function connect({ file, args, env }, cwd, onFrame, onExit) {
  const child = spawn(file, args, {
    cwd,
    env,
    windowsHide: true,
    detached: !win,
    stdio: ["pipe", "pipe", "ignore"],
  });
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
  child.once("close", (code) => end(Error("CLI 已退出 (" + code + ")")));
  child.stdin.on("error", end);
  child.stdout.on("error", end);
  const lines = require("node:readline").createInterface({ input: child.stdout, crlfDelay: Infinity });
  lines.on("line", (line) => {
    if (closed || !line.trim()) return;
    try {
      const frame = JSON.parse(line);
      if (frame.method) return onFrame(frame);
      const waiter = pending.get(frame.id);
      if (waiter) frame.error ? waiter.reject(Object.assign(Error(frame.error.message), {code:frame.error.code, codexErrorInfo:frame.error.data?.codexErrorInfo})) : waiter.resolve(frame.result);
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
      });
    },
  };
}
module.exports = { providers, listProviders, launch, profiles, connect, timeout, terminate, additionalDirectories };
