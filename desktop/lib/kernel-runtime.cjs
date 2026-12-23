// 内核运行时的公共约定：配置决定服务身份，停止标记阻止后台监督者与登录任务自拉起（启动桌面端时自动清除并拉起），PID 文件只用于观测。
const fs = require("node:fs/promises");
const path = require("node:path");
const net = require("node:net");
const { createHash } = require("node:crypto");

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

function runtimePaths(configPath) {
  const fullPath = path.resolve(configPath);
  const key = createHash("sha256").update(process.platform === "win32" ? fullPath.toLowerCase() : fullPath).digest("hex").slice(0, 12);
  const directory = path.join(path.dirname(fullPath), `runtime-${key}`);
  return {
    directory,
    state: path.join(directory, "state.json"),
    lock: path.join(directory, "supervisor.lock"),
    stopped: path.join(directory, "stopped"),
    log: path.join(directory, "kernel.log"),
  };
}

async function readJson(file) {
  try { return JSON.parse((await fs.readFile(file, "utf8")).replace(/^\uFEFF/, "")); }
  catch (error) { if (error.code === "ENOENT") return undefined; throw error; }
}

async function writeJson(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  await fs.writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  await fs.rename(temporary, file);
}

async function exists(file) {
  return fs.access(file).then(() => true, error => {
    if (error.code === "ENOENT") return false;
    throw error;
  });
}

function processAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code === "EPERM"; }
}

function portIsOpen(host, port) {
  return new Promise(resolve => {
    const socket = net.createConnection({ host, port });
    const finish = value => { socket.destroy(); resolve(value); };
    socket.setTimeout(400);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
  });
}

async function ownsDevelopmentEndpoint(configPath, port) {
  const files = runtimePaths(configPath);
  const [state, lock] = await Promise.all([readJson(files.state), readJson(files.lock)]);
  return state?.configPath === configPath && state.port === port && state.projectRoot === path.resolve(__dirname, "../..")
    && lock?.pid === state.supervisorPid && processAlive(state.supervisorPid) && processAlive(state.kernelPid);
}

// 端口打开不等于内核就绪：使用真实 token 完成有界 MCP 握手并核对服务身份。
async function inspectEndpoint(config) {
  if (!(await portIsOpen(config.host, config.port))) return { open: false, healthy: false };
  try {
    if (process.env.DASHBEAR_DEV_PROFILE && !await ownsDevelopmentEndpoint(config.configPath, config.port)) {
      return { open: true, healthy: false, error: "开发端口已占用，未连接或停止其他实例。" };
    }
    const raw = await readJson(config.configPath);
    const response = await fetch(config.endpoint, {
      method: "POST",
      headers: { Authorization: `Bearer ${raw.callers[0].token}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {
        protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "dashbear-runtime-monitor", version: require("../../package.json").version },
      } }),
      signal: AbortSignal.timeout(1500),
    });
    if (!response.ok) return { open: true, healthy: false, error: `MCP 握手返回 HTTP ${response.status}` };
    const body = await response.text();
    const messages = response.headers.get("content-type")?.includes("text/event-stream")
      ? body.split(/\r?\n\r?\n/).flatMap(event => {
          const data = event.split(/\r?\n/).filter(line => line.startsWith("data:")).map(line => line.slice(5).trimStart()).join("\n");
          return data ? [JSON.parse(data)] : [];
        })
      : [JSON.parse(body)];
    const valid = messages.some(message => message.id === 1 && message.result?.serverInfo?.name === "dashbear-research-kernel");
    return { open: true, healthy: valid, ...(!valid ? { error: "端口响应不属于已认证的 DashBear 内核" } : {}) };
  } catch {
    // 网络、响应和配置错误不回传原始正文，避免把凭据带入管理台。
    return { open: true, healthy: false, error: "内核 MCP 握手失败或超时" };
  }
}

module.exports = { delay, runtimePaths, readJson, writeJson, exists, processAlive, portIsOpen, inspectEndpoint, ownsDevelopmentEndpoint };
