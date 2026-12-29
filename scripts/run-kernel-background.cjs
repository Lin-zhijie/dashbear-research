// 独立于 Electron 的轻量监督进程。只恢复意外退出的内核；用户停止标记优先于恢复策略。
const fs = require("node:fs/promises");
const { openSync, closeSync } = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { delay, runtimePaths, readJson, writeJson, exists, processAlive, portIsOpen } = require("../desktop/lib/kernel-runtime.cjs");
const { runtimeSettings } = require("../desktop/lib/config.cjs");
const { assertHomeReady, migratedAlias } = require("../shared/dashbear-home.cjs");

async function run() {
  const projectRoot = path.resolve(__dirname, "..");
  const configPath = migratedAlias(path.resolve(process.env.DASHBEAR_KERNEL_CONFIG ?? process.argv[2] ?? ""));
  if (!process.env.DASHBEAR_KERNEL_CONFIG && !process.argv[2]) throw new Error("后台内核需要明确的配置路径");
  assertHomeReady(process.env, { config: configPath });
  const files = runtimePaths(configPath);
  await fs.mkdir(files.directory, { recursive: true });
  if (await exists(files.stopped)) return;
  const initialConfig = await readJson(configPath);
  // 任务模式由计划任务负责启动内核，后台监督者不再启动第二个所有者。
  const taskMode = runtimeSettings(initialConfig).mode === "windows-task";
  if (taskMode && process.env.DASHBEAR_KERNEL_TASK_RUNNER !== "1") return;
  // 先完整写入声明，再原子硬链接为锁，竞争者不会读到“已创建但尚未写完”的半个 JSON。
  const claim = `${files.lock}.${process.pid}.claim`;
  await fs.writeFile(claim, JSON.stringify({ pid: process.pid }), { flag: "wx", mode: 0o600 });
  let locked = false;
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      try { await fs.link(claim, files.lock); locked = true; break; }
      catch (error) {
        if (error.code !== "EEXIST") throw error;
        const owner = await readJson(files.lock);
        if (processAlive(owner?.pid)) return;
        // 只有一个回收者处理陈旧锁；竞争者稍后重新读取新所有者，不能一起删掉新锁。
        const reclaim = `${files.lock}.reclaim`;
        try {
          await fs.mkdir(reclaim);
          try {
            const latest = await readJson(files.lock);
            if (!processAlive(latest?.pid)) await fs.rm(files.lock, { force: true });
          } finally { await fs.rmdir(reclaim); }
        } catch (reclaimError) { if (reclaimError.code !== "EEXIST") throw reclaimError; }
        await delay(75);
      }
    }
  } finally { await fs.rm(claim, { force: true }); }
  if (!locked) throw new Error("后台实例锁未释放，请检查原监督进程或锁目录");
  let child;
  let terminate = false;
  let restarts = 0;
  const state = { projectRoot: process.env.DASHBEAR_KERNEL_SOURCE_ROOT ?? projectRoot, configPath, supervisorPid: process.pid, restarts };
  const persist = patch => writeJson(files.state, Object.assign(state, patch));
  const stopSignal = () => { terminate = true; };
  process.on("SIGTERM", stopSignal);
  process.on("SIGINT", stopSignal);
  try {
    while (!terminate && !(await exists(files.stopped))) {
      const config = await readJson(configPath);
      if (process.env.DASHBEAR_DEV_PROFILE) {
        require("../shared/development.cjs").validateDevelopmentConfig(process.env.DASHBEAR_DEV_PROFILE, configPath, config);
        state.port = config.port;
      }
      // 后台进程绝不清理占用端口的其他实例；控制器必须先完成身份验证和显式停止。
      if (await portIsOpen(config.host ?? "127.0.0.1", config.port ?? 37621)) {
        await persist({ phase: "error", kernelPid: null, error: "端口已有监听，后台内核没有接管或终止该进程" });
        return;
      }
      // 日志跨管理台会话持久化，重启前截断超大历史，避免恢复循环无限扩张日志。
      const size = await fs.stat(files.log).then(stat => stat.size, () => 0);
      if (size > 2 * 1024 * 1024) await fs.rename(files.log, `${files.log}.previous`).catch(() => undefined);
      const log = openSync(files.log, "a", 0o600);
      let exited;
      try {
        child = spawn(process.execPath, [path.join(projectRoot, "dist", "server.js"), `--dashbear-kernel-root=${projectRoot}`], {
          cwd: projectRoot, env: { ...process.env, DASHBEAR_KERNEL_CONFIG: configPath },
          stdio: ["ignore", log, log], windowsHide: true,
        });
        // error 与 exit 都安装监听，缺失 Node/构建产物不会留下无响应监督者。
        child.once("error", () => { exited = { error: "内核子进程无法启动" }; });
        child.once("exit", (code, signal) => { exited = { code, signal }; });
      } finally { closeSync(log); }
      const started = Date.now();
      await persist({ phase: "starting", kernelPid: child.pid ?? null, startedAt: new Date().toISOString(), error: null, restarts });
      while (!exited && !terminate && !(await exists(files.stopped))) await delay(150);
      if (!exited) {
        child.kill("SIGTERM");
        const deadline = Date.now() + 5000;
        while (!exited && Date.now() < deadline) await delay(50);
        if (!exited) child.kill("SIGKILL");
        await persist({ phase: "stopped", kernelPid: null });
        return;
      }
      child = undefined;
      restarts = Date.now() - started > 60_000 ? 1 : restarts + 1;
      await persist({ phase: "recovering", kernelPid: null, restarts, error: "内核意外退出，后台正在恢复" });
      // 有上限的退避避免故障循环占满 CPU；等待期间仍快速响应用户停止。
      const retryAt = Date.now() + Math.min(30_000, 500 * 2 ** Math.min(restarts - 1, 6));
      while (!terminate && !(await exists(files.stopped)) && Date.now() < retryAt) await delay(150);
    }
    await persist({ phase: "stopped", kernelPid: null });
  } finally {
    if (child && processAlive(child.pid)) child.kill("SIGTERM");
    const owner = await readJson(files.lock);
    if (owner?.pid === process.pid) await fs.rm(files.lock, { force: true });
  }
}

// A previously registered login task keeps its original path after a desktop update.
const root = path.resolve(__dirname, "..");
const selected = process.env.DASHBEAR_DEV_PROFILE || process.env.DASHBEAR_KERNEL_TASK_RUNNER === "1"
  ? root : require("../desktop/lib/version-store.cjs").versionStore(root).selected();
if (selected !== root) {
  process.chdir(selected);
  require(path.join(selected, "scripts/run-kernel-background.cjs"));
} else {
  run().catch(error => { console.error(error.message); process.exitCode = 1; });
}
