// 使用随机端口、独立配置/数据库和真实后台进程验证生命周期，不触碰正在使用的科研内核。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { createServer as createHttpServer } from "node:http";
import { promises as fs } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

const require = createRequire(import.meta.url);
const { KernelProcess } = require("../desktop/lib/kernel-process.cjs");
const { runtimePaths, readJson, delay, inspectEndpoint, portIsOpen } = require("../desktop/lib/kernel-runtime.cjs");
const { callTool } = require("../desktop/lib/mcp-client.cjs");
const projectRoot = path.resolve(import.meta.dirname, "..");
const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "dashbear-lifecycle-"));
process.env.DASHBEAR_HOME = path.join(tempRoot, ".dashbear");
const configPath = path.join(tempRoot, "配置 with spaces.json");
const workspace = path.join(tempRoot, "workspace");
await fs.mkdir(workspace);
const reservation = createServer();
await new Promise(resolve => reservation.listen(0, "127.0.0.1", resolve));
const port = reservation.address().port;
await new Promise(resolve => reservation.close(resolve));
const token = "lifecycle-smoke-only-0123456789abcdef";
await fs.writeFile(configPath, JSON.stringify({ host: "127.0.0.1", port,
  databasePath: path.join(tempRoot, "kernel.sqlite3"), traceLogPath: path.join(tempRoot, "trace.ndjson"),
  callers: [{ token, callerId: "lifecycle-smoke", kind: "external-agent" }],
}));
const config = { host: "127.0.0.1", port, configPath, endpoint: `http://127.0.0.1:${port}/mcp`, runtime: { mode: "background" } };
const files = runtimePaths(configPath);
const controller = new KernelProcess(projectRoot);
const results = [];
const check = (name, value) => { assert.ok(value, name); results.push({ name, passed: true }); console.log(`PASS ${name}`); };

async function anotherManager({ forbidBuild = false } = {}) {
  const source = `const { KernelProcess } = require(process.env.TEST_MANAGER_MODULE);
    const manager = new KernelProcess(process.env.TEST_PROJECT_ROOT);
    if (process.env.TEST_NO_BUILD === '1') manager.ensureBuild = () => { throw new Error('管理台连接不得构建内核'); };
    manager.initialize(JSON.parse(process.env.TEST_KERNEL_SUMMARY)).then(state => console.log(JSON.stringify(state))).catch(error => { console.error(error.message); process.exitCode = 1; });`;
  const child = spawn(process.execPath, ["-e", source], {
    env: { ...process.env, TEST_MANAGER_MODULE: path.join(projectRoot, "desktop/lib/kernel-process.cjs"),
      TEST_PROJECT_ROOT: projectRoot, TEST_KERNEL_SUMMARY: JSON.stringify(config), TEST_NO_BUILD: forbidBuild ? "1" : "0",
      DASHBEAR_KERNEL_CONFIG: configPath, DASHBEAR_NODE_EXE: process.execPath },
    stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
  });
  let output = "", errors = "";
  child.stdout.on("data", chunk => { output += chunk; });
  child.stderr.on("data", chunk => { errors += chunk; });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { child.kill(); reject(new Error("管理进程退出超时")); }, 25_000);
    child.once("exit", code => { clearTimeout(timer); code === 0 ? resolve() : reject(new Error(errors || output)); });
    child.once("error", reject);
  });
  return JSON.parse(output.trim());
}

try {
  const first = await anotherManager();
  check("管理进程自然退出后后台内核仍通过真实 MCP 握手", first.state === "running" && (await inspectEndpoint(config)).healthy);
  const reopened = await anotherManager({ forbidBuild: true });
  check("重新打开管理进程复用原 PID/启动时间，且没有构建", reopened.pid === first.pid && reopened.startedAt === first.startedAt);
  const again = await controller.start(config);
  check("重复启动为幂等连接，不重启健康实例", again.pid === first.pid);
  const created = await callTool(config.endpoint, token, "research_create_topic", {
    title: "生命周期验收", goal: "验证停止重启保留数据", workspaceRoot: workspace, idempotencyKey: "lifecycle-create",
  });
  process.kill(first.pid, "SIGKILL");
  const recoveryDeadline = Date.now() + 12_000;
  let recovered;
  do {
    await delay(200);
    recovered = await controller.refresh(config);
  } while ((recovered.state !== "running" || recovered.pid === first.pid) && Date.now() < recoveryDeadline);
  check("内核意外退出由独立监督进程恢复，管理台显示新 PID", recovered.state === "running" && recovered.pid !== first.pid);
  await controller.stop(config);
  await delay(900);
  check("显式停止后后台不自动恢复", !(await portIsOpen(config.host, config.port)));
  const reopenedAfterStop = await anotherManager();
  check("退出再打开管理台自动拉起已停止的内核", reopenedAfterStop.state === "running" && (await inspectEndpoint(config)).healthy);
  await controller.stop(config);
  const started = await controller.start(config);
  check("停止后也可以手动启动", started.state === "running");
  const restarted = await controller.restart(config);
  check("显式重启产生新实例", restarted.state === "running" && restarted.pid !== started.pid);
  const topics = await callTool(config.endpoint, token, "research_list_topics", {});
  check("停止和重启保留同一配置和数据库", topics.items.some(topic => topic.id === created.topic.id));
  await controller.stop(config);
  await fs.rm(files.stopped, { force: true });
  const concurrent = await Promise.all([anotherManager(), anotherManager()]);
  const concurrentRuntime = await readJson(files.state);
  const concurrentLock = await readJson(files.lock);
  check("两个管理进程同时初始化仍只有同一内核和监督者", concurrent[0].state === "running"
    && concurrent[0].pid === concurrent[1].pid && concurrentRuntime.supervisorPid === concurrentLock.pid);
  await controller.stop(config);
  const foreign = createHttpServer((_request, response) => {
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { serverInfo: { name: "foreign-service" } } }));
  });
  await new Promise(resolve => foreign.listen(port, "127.0.0.1", resolve));
  try {
    await assert.rejects(controller.start(config), /未终止/);
    await assert.rejects(controller.stop(config), /未停止/);
    check("同端口非 DashBear 服务不能被接管、停止或误报运行", foreign.listening && !(await inspectEndpoint(config)).healthy);
  } finally { await new Promise(resolve => foreign.close(resolve)); }
  const latest = await readJson(files.state);
  check("后台状态包含恢复记录且不保存 token", latest.restarts >= 0 && !JSON.stringify(latest).includes(token));
} finally {
  await controller.stop(config).catch(error => console.error(`清理测试内核失败：${error.message}`));
  if (process.env.DASHBEAR_LIFECYCLE_EVIDENCE) {
    await fs.writeFile(path.resolve(process.env.DASHBEAR_LIFECYCLE_EVIDENCE), `${JSON.stringify({ results }, null, 2)}\n`);
  }
  const resolved = path.resolve(tempRoot);
  if (!resolved.startsWith(path.join(os.tmpdir(), "dashbear-lifecycle-"))) throw new Error("拒绝清理非测试目录");
  await fs.rm(resolved, { recursive: true, force: true });
}
