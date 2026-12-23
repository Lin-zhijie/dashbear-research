// 管理台只连接和控制独立内核，退出 UI 不传播停止；同一实例的控制命令必须串行。
const { spawn, spawnSync } = require('node:child_process');
const { EventEmitter } = require('node:events');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const { findProcessByPort, isProjectKernel, looksLikeKernelServer, killProcess } = require('./process-discovery.cjs');
const { delay, runtimePaths, readJson, exists, processAlive, inspectEndpoint, portIsOpen } = require('./kernel-runtime.cjs');

class KernelProcess extends EventEmitter {
  constructor(projectRoot) {
    super();
    this.projectRoot = projectRoot;
    this.state = 'stopped';
    this.lastLogs = [];
    this.queue = Promise.resolve();
    this.busy = false;
  }

  snapshot(config) {
    return { state: this.state, pid: this.externalPid, endpoint: config?.endpoint,
      startedAt: this.startedAt, error: this.error, logs: [...this.lastLogs],
      runtimeMode: config?.runtime?.mode, checkedAt: this.checkedAt };
  }

  setState(state, error) {
    this.state = state;
    this.error = error;
    this.checkedAt = new Date().toISOString();
    this.emit('state', this.snapshot());
  }

  enqueue(action) {
    const operation = this.queue.then(async () => {
      this.busy = true;
      try { return await action(); }
      catch (error) { this.setState('error', error.message); throw error; }
      finally { this.busy = false; }
    });
    this.queue = operation.catch(() => undefined);
    return operation;
  }

  ensureBuild() {
    // 健康内核运行时绝不构建/接管；仅在启动缺失或已停止的实例时检查产物。
    const serverPath = path.join(this.projectRoot, 'dist', 'server.js');
    let needsBuild = !fsSync.existsSync(serverPath);
    if (process.env.DASHBEAR_DEV_PROFILE) {
      if (needsBuild) throw Error('请在开发源码目录运行 npm run build。');
      return;
    }
    if (fsSync.existsSync(path.join(this.projectRoot, 'runtime', 'node.exe'))) {
      if (needsBuild) throw new Error('安装目录缺少内核，请重新安装 DashBear。');
      return;
    }
    if (!needsBuild) {
      const baseline = fsSync.statSync(serverPath).mtimeMs;
      const scan = directory => {
        for (const entry of fsSync.readdirSync(directory, { withFileTypes: true })) {
          if (entry.name.startsWith('.')) continue;
          const fullPath = path.join(directory, entry.name);
          if (entry.isDirectory()) scan(fullPath);
          else if (/\.(ts|sql)$/.test(entry.name) && fsSync.statSync(fullPath).mtimeMs > baseline) needsBuild = true;
        }
      };
      scan(path.join(this.projectRoot, 'src'));
    }
    if (!needsBuild) return;
    this.setState('building');
    const options = { cwd: this.projectRoot, encoding: 'utf8', windowsHide: true };
    const result = process.platform === 'win32'
      ? spawnSync(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', 'npm run build'], options)
      : spawnSync('npm', ['run', 'build'], options);
    if (result.status !== 0) throw new Error(`内核构建失败：${result.stderr || result.stdout || result.error?.message}`);
  }

  async refresh(config, { force = false } = {}) {
    if (this.busy && !force) return this.snapshot(config);
    if (this.refreshing) return this.refreshing;
    this.refreshing = this.inspect(config).finally(() => { this.refreshing = undefined; });
    return this.refreshing;
  }

  async inspect(config) {
    const files = runtimePaths(config.configPath);
    const runtime = await readJson(files.state);
    const owned = runtime?.projectRoot === this.projectRoot && runtime?.configPath === config.configPath;
    const endpoint = await inspectEndpoint(config);
    this.lastLogs = await this.readLogs(files.log);
    if (endpoint.healthy) {
      const runtimePid = owned && processAlive(runtime.kernelPid) ? runtime.kernelPid : undefined;
      // PID 只在首次连接/实例变化时查询，普通刷新不启动 PowerShell。
      if (runtimePid) this.externalPid = runtimePid;
      else if (!processAlive(this.externalPid)) {
        const processInfo = findProcessByPort(config.port);
        this.externalPid = processInfo?.pid;
        this.startedAt = processInfo?.createdAt;
      }
      if (runtimePid) this.startedAt = runtime.startedAt;
      this.setState('running');
    } else {
      this.externalPid = undefined;
      this.startedAt = undefined;
      if (endpoint.open) this.setState('error', endpoint.error);
      else if (owned && processAlive(runtime.supervisorPid) && !(await exists(files.stopped))) {
        this.setState('starting', runtime.error ?? undefined);
      } else this.setState('stopped');
    }
    return this.snapshot(config);
  }

  async readLogs(file) {
    try {
      const handle = await fs.open(file, 'r');
      try {
        const stat = await handle.stat();
        const size = Math.min(stat.size, 24 * 1024);
        const buffer = Buffer.alloc(size);
        await handle.read(buffer, 0, size, stat.size - size);
        return buffer.toString('utf8').trimEnd().split(/\r?\n/).slice(-120);
      } finally { await handle.close(); }
    } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  }

  initialize(config) {
    return this.enqueue(async () => {
      await this.refresh(config, { force: true });
      if (this.state === 'running' || await exists(runtimePaths(config.configPath).stopped)) return this.snapshot(config);
      return this.startInternal(config);
    });
  }

  start(config) { return this.enqueue(() => this.startInternal(config)); }
  stop(config) { return this.enqueue(() => this.stopInternal(config)); }
  restart(config) {
    return this.enqueue(async () => {
      await this.stopInternal(config);
      return this.startInternal(config);
    });
  }

  imageDirectory() {
    return path.join(process.env.ProgramData ?? 'C:\\ProgramData', 'DashBear', 'research-kernel');
  }

  async currentImage() {
    const runner = path.join(this.imageDirectory(), 'run-kernel.ps1');
    const text = await fs.readFile(runner, 'utf8').catch(() => undefined);
    const match = text?.match(/image-[0-9a-f]{32}/);
    return match ? path.join(this.imageDirectory(), match[0]) : undefined;
  }

  async imageIsStale() {
    const image = await this.currentImage();
    if (image === undefined) return true;
    const [workspace, deployed] = await Promise.all([
      fs.stat(path.join(this.projectRoot, 'dist', 'server.js')).catch(() => undefined),
      fs.stat(path.join(image, 'dist', 'server.js')).catch(() => undefined),
    ]);
    if (workspace === undefined) return false;
    if (deployed === undefined) return true;
    return workspace.mtimeMs > deployed.mtimeMs + 1000;
  }

  // 停止意图标记会让后台监督者直接退出（run-kernel-background.cjs），重新部署前必须清掉。
  async clearStopIntent(config) {
    await fs.rm(runtimePaths(config.configPath).stopped, { force: true });
  }

  async startInternal(config) {
    const files = runtimePaths(config.configPath);
    const endpoint = await inspectEndpoint(config);
    if (endpoint.healthy) {
      await fs.rm(files.stopped, { force: true });
      return this.refresh(config, { force: true });
    }
    if (endpoint.open) throw new Error(`${endpoint.error}；未终止占用端口的进程。`);
    this.ensureBuild();
    await fs.mkdir(files.directory, { recursive: true });
    await fs.rm(files.stopped, { force: true });
    this.setState('starting');
    if (config.runtime.mode === 'windows-task') {
      this.runTask('/Run', config.runtime.taskName);
    } else {
      // 不保留管道和 ChildProcess 引用，Electron 正常退出或崩溃都不向后台传播退出。
      const log = fsSync.openSync(files.log, 'a', 0o600);
      try {
        const child = spawn(process.env.DASHBEAR_NODE_EXE ?? 'node', [path.join(this.projectRoot, 'scripts', 'run-kernel-background.cjs'), config.configPath], {
          cwd: this.projectRoot, env: { ...process.env, DASHBEAR_KERNEL_CONFIG: config.configPath },
          detached: true, stdio: ['ignore', log, log], windowsHide: true,
        });
        await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
        child.unref();
      } finally { fsSync.closeSync(log); }
    }
    const deadline = Date.now() + 15_000;
    do {
      const current = await this.refresh(config, { force: true });
      if (current.state === 'running') return current;
      await delay(150);
    } while (Date.now() < deadline);
    await fs.writeFile(files.stopped, new Date().toISOString());
    throw new Error('内核在 15 秒内未通过 MCP 握手，请查看内核日志后重试启动。');
  }

  async stopInternal(config) {
    const files = runtimePaths(config.configPath);
    const endpoint = await inspectEndpoint(config);
    if (endpoint.open && !endpoint.healthy) throw new Error(`${endpoint.error}；无法确认身份，未停止任何进程。`);
    await fs.mkdir(files.directory, { recursive: true });
    // 停止意图先于进程终止，监督者不能把手动停止当成故障恢复。
    await fs.writeFile(files.stopped, new Date().toISOString());
    this.setState('stopping');
    if (config.runtime.mode === 'windows-task') {
      if (endpoint.open) this.runTask('/End', config.runtime.taskName);
    } else {
      const runtime = await readJson(files.state);
      const supervised = runtime?.projectRoot === this.projectRoot && runtime?.configPath === config.configPath && processAlive(runtime.supervisorPid);
      if (!supervised && endpoint.open) {
        if (process.env.DASHBEAR_DEV_PROFILE) throw Error('仅可停止当前开发目录的内核。');
        // 兼容升级前实例：认证端点之外，仍确认 Node 命令行属于内核，再执行停止。
        const existing = findProcessByPort(config.port);
        if (!(isProjectKernel(existing, this.projectRoot) || looksLikeKernelServer(existing))) {
          throw new Error('无法确认监听进程属于内核，已保留该进程。');
        }
        killProcess(existing.pid);
      }
    }
    const deadline = Date.now() + 10_000;
    do {
      const lock = await readJson(files.lock);
      if (!(await portIsOpen(config.host, config.port)) && !processAlive(lock?.pid)) {
        this.externalPid = undefined;
        this.startedAt = undefined;
        this.setState('stopped');
        return this.snapshot(config);
      }
      await delay(100);
    } while (Date.now() < deadline);
    throw new Error('内核停止未完成，请检查后台任务权限或日志；没有把仍在运行的内核标成已停止。');
  }

  runTask(action, taskName) {
    if (process.env.DASHBEAR_DEV_PROFILE) throw Error('开发模式不操作系统计划任务。');
    if (process.platform !== 'win32') throw new Error('Windows 任务模式仅支持 Windows');
    const result = spawnSync('schtasks.exe', [action, '/TN', taskName], { encoding: 'utf8', windowsHide: true });
    if (result.status !== 0) throw new Error(`系统内核任务操作失败：${result.stderr || result.stdout || result.error?.message}`);
  }
}

module.exports = { KernelProcess };
