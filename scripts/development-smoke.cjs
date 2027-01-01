// Run after npm run build. Both Electron instances, including the daily one, use disposable profiles.
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const assert = require("node:assert/strict");
const { spawn, execFileSync } = require("node:child_process");
const { once } = require("node:events");
const { randomBytes } = require("node:crypto");
const { delay, inspectEndpoint, runtimePaths, processAlive, readJson } = require("../desktop/lib/kernel-runtime.cjs");
const { developmentEnvironment, prepareDevelopment, freePort } = require("./development.cjs");
const root = path.resolve(__dirname, "..");

function electronFixture() {
  const { app, dialog } = require("electron");
  dialog.showErrorBox = (title, message) => { console.error(title, message); app.exit(1); };
  dialog.showMessageBox = async (...args) => { console.error(args.at(-1).message); return { response: 0 }; };
  process.on("uncaughtException", err => { console.error(err.stack); app.exit(1); });
  app.disableHardwareAcceleration();
  app.on("browser-window-created", (_, window) => {
    window.show = window.maximize = window.focus = () => {};
    window.webContents.once("did-finish-load", () => {
      process.on("message", async ({ name, args }) => {
        if (name === "quit") return app.quit();
        try {
          if (name === "installFromCard") {
            const value = await window.webContents.executeJavaScript(`(async () => {
              const waitFor = async predicate => {
                for (let i=0; i<2000; i++) {
                  const value = predicate();
                  if (value) return value;
                  await new Promise(resolve => setTimeout(resolve, 50));
                }
                throw Error("Plugin card timed out");
              };
              const nav = await waitFor(() => document.querySelector('[data-nav-global="plugins"]'));
              nav.click();
              const card = await waitFor(() => document.querySelector('[data-testid="plugin-updates"]'));
              const button = await waitFor(() => Array.from(card.querySelectorAll('button')).find(b => /安装\\s*文献台/.test(b.textContent)));
              button.click();
              await waitFor(() => {
                const err = card.querySelector('[role="alert"]');
                if (err) throw Error(err.textContent);
                return document.querySelector('[data-testid="plugin-updates"]')?.textContent.includes("已安装");
              });
              return card.textContent.includes("可安装插件");
            })()`);
            return process.send({ value });
          }
          const value = name === "identity"
            ? { userData: app.getPath("userData"), home: app.getPath("home"), name: app.getName(), title: window.getTitle(),
                visible: window.isVisible(), badge: await window.webContents.executeJavaScript("document.querySelector('.db-dev-badge')?.textContent") }
            : await window.webContents.executeJavaScript("window.dashbear[" + JSON.stringify(name) + "](..." + JSON.stringify(args) + ")");
          process.send({ value });
        } catch (err) { process.send({ error: err.message }); }
      });
      process.send({ ready: true });
    });
  });
  require(path.join(process.env.DB_FIXTURE_SOURCE, "desktop/main.cjs"));
}

async function test() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "db-parallel-"));
  const scratch = path.join(root, "tmp");
  fs.mkdirSync(scratch, { recursive: true });
  const source = fs.mkdtempSync(path.join(scratch, "daily-fixture-"));
  const processes = [];
  const configs = [];
  function launch(env, checkout) {
    const child = spawn(require("electron"), [__filename, "--user-data-dir=" + env.DASHBEAR_USER_DATA_DIR], {
      cwd: checkout, env: { ...env, DB_FIXTURE_SOURCE: checkout }, windowsHide: true,
      stdio: ["ignore", "ignore", "pipe", "ipc"],
    });
    processes.push(child);
    let output = "";
    child.stderr.on("data", chunk => { output = (output + chunk).slice(-1200); });
    const receive = () => new Promise((resolve, reject) => {
      const fail = () => finish({ error: "Desktop exited or timed out: " + output });
      const timer = setTimeout(fail, 135000);
      function finish({ error, value, ready }) {
        clearTimeout(timer);
        child.off("exit", fail);
        child.off("message", finish);
        if (error) reject(Error(error));
        else resolve(ready ?? value);
      }
      child.once("exit", fail);
      child.once("message", finish);
    });
    return { child, receive, call(name, ...args) {
      const result = receive();
      child.send({ name, args });
      return result;
    } };
  }
  async function boot(env, checkout) {
    const instance = launch(env, checkout);
    console.log("Starting hidden desktop", instance.child.pid);
    assert.equal(await instance.receive(), true);
    console.log("Renderer ready");
    for (let i = 0; i < 100; i++) {
      const state = await instance.call("getState");
      if (state.kernel.state === "running") {
        assert.equal(state.config.configPath, env.DASHBEAR_KERNEL_CONFIG);
        return { ...instance, ...state };
      }
      if (state.kernel.state === "error") throw Error(state.kernel.error);
      await delay(200);
    }
    throw Error("Kernel did not start");
  }
  try {
    // Copy just the built app to avoid registering or writing into a real source example.
    for (const file of ["package.json", "desktop", "shared", "scripts", "packages", "config", "dist"]) {
      fs.cpSync(path.join(root, file), path.join(source, file), { recursive: true,
        filter: name => !["node_modules", "renderer-src"].includes(path.basename(name)) });
    }
    fs.mkdirSync(path.join(source, "src"));
    const daily = developmentEnvironment(source, { ...process.env, LOCALAPPDATA: temp });
    delete daily.DASHBEAR_DEV_PROFILE;
    for (const dir of [daily.LOCALAPPDATA, daily.APPDATA, daily.HOME, daily.TEMP, daily.DASHBEAR_USER_DATA_DIR,
      path.dirname(daily.DASHBEAR_KERNEL_CONFIG)]) fs.mkdirSync(dir, { recursive: true });
    const port = await freePort();
    const token = randomBytes(32).toString("hex");
    fs.writeFileSync(daily.DASHBEAR_KERNEL_CONFIG, JSON.stringify({
      host: "127.0.0.1", port, runtime: { mode: "background" },
      callers: [{ token, kind: "external-agent", callerId: "test" }],
    }));
    configs.push(daily.DASHBEAR_KERNEL_CONFIG);
    const normal = await boot(daily, source);
    const before = fs.readFileSync(daily.DASHBEAR_KERNEL_CONFIG);
    const inherited = { ...daily, DASHBEAR_KERNEL_TOKEN: token, DASHBEAR_KERNEL_URL: normal.config.endpoint,
      CODEX_HOME: daily.HOME, CLAUDE_CONFIG_DIR: daily.HOME, DASHBEAR_KERNEL_TASK_RUNNER: "1" };
    const { env, raw } = await prepareDevelopment(inherited);
    configs.push(env.DASHBEAR_KERNEL_CONFIG);
    assert.notEqual(raw.port, port);
    assert.notEqual(raw.port, 37621);
    assert(!raw.callers.some(c => c.token === token));
    assert(!env.DASHBEAR_KERNEL_TOKEN && !env.CODEX_HOME && !env.CLAUDE_CONFIG_DIR && !env.DASHBEAR_KERNEL_TASK_RUNNER);
    const run = (...args) => execFileSync(process.execPath, ["scripts/development.cjs", ...args],
      { cwd: root, env: inherited, windowsHide: true, timeout: 45000, encoding: "utf8" });
    const archive = process.argv[2];
    if (archive && archive !== "--online") run("plugin", "literature", "--source=" + path.resolve(archive));
    const dev = await boot(env, root);
    const left = await normal.call("identity"), right = await dev.call("identity");
    for (const desktop of [left, right]) {
      assert.equal(desktop.name, "DashBear");
      assert.equal(desktop.title, "DashBear");
    }
    assert(!left.visible && !right.visible);
    assert.equal(right.userData, env.DASHBEAR_USER_DATA_DIR);
    assert.equal(right.home, env.HOME);
    assert.notEqual(left.userData, right.userData);
    assert.equal(right.badge, "开发版");
    assert(!left.badge);
    console.log("Verified application name and window title:", left.name, right.name, "with development badge only on the second window");
    for (const field of ["configPath", "databasePath", "traceLogPath", "endpoint"]) {
      assert.notEqual(dev.config[field], normal.config[field], field);
    }
    assert.notEqual(normal.kernel.pid, dev.kernel.pid);
    console.log("Two hidden managers and two kernels", normal.child.pid, dev.child.pid, normal.kernel.pid, dev.kernel.pid);
    console.log("Independent profiles, tokens, logs, databases and ports", port, raw.port);
    assert.equal(JSON.parse(run("cli", "doctor", "--json")).ok, true);
    assert.equal((await dev.call("appUpdate", "status")).development, true);
    if (archive === "--online") {
      assert.equal(await dev.call("installFromCard"), true);
      assert.equal((await dev.call("appUpdate", "status")).plugin.action, "none");
      assert(!fs.existsSync(path.join(env.HOME, ".local/bin/dashbear-literature.cmd")));
      console.log("Plugin manager UI downloaded the GitHub asset and attached it without altering global commands.");
    }
    await assert.rejects(dev.call("appUpdate", "check"), /源码/);
    await assert.rejects(dev.call("setAgentMcp", "codex", true), /MCP/);
    // The terminal no longer exposes the former tool management operation.
    await assert.rejects(dev.call("desk", "manage", { id: "codex", action: "install" }), /未知操作/);
    await assert.rejects(dev.call("openPluginStandalone", { pluginId: "literature" }), /嵌入式/);
    console.log("Scoped CLI, update and external client protections OK");
    const topics = async app => (await app.call("listTopics")).items;
    const a = path.join(temp, "正式课题"), b = path.join(env.DASHBEAR_DEV_PROFILE, "topics", "开发课题");
    fs.mkdirSync(a); fs.mkdirSync(b);
    const create = (app, dir) => app.call("createTopic", { title: path.basename(dir), workspaceRoot: dir, idempotencyKey: randomBytes(16).toString("hex") });
    await create(normal, a);
    const authPath = path.join(a, ".dashbear", "topic-auth.json");
    const auth = fs.readFileSync(authPath);
    await assert.rejects(create(dev, a), /开发模式/);
    const link = path.join(path.dirname(b), "指向日常课题");
    fs.symlinkSync(a, link, "junction");
    try { await assert.rejects(create(dev, link), /开发模式/); }
    finally { fs.unlinkSync(link); }
    await create(dev, b);
    assert.deepEqual((await topics(normal)).map(t => t.workspaceRoot), [a]);
    const devTopics = await topics(dev);
    assert(devTopics.some(t => t.workspaceRoot === b));
    assert(devTopics.some(t => t.workspaceRoot.endsWith("seed-is-all-you-need")));
    assert(devTopics.every(t => t.workspaceRoot.startsWith(env.DASHBEAR_DEV_PROFILE + path.sep)));
    if (archive) {
      const plugins = await dev.call("listPlugins");
      assert(plugins.some(p => p.manifest.id === "literature" && p.enabled && !p.loadError));
      assert.equal((await normal.call("listPlugins")).length, 0);
      console.log("Literature enabled in development only");
    }
    console.log("Independent sample and real topic writes OK. Daily workspace rejected before writing.");
    const second = launch(env, root);
    const [code] = await once(second.child, "exit", { signal: AbortSignal.timeout(15000) });
    assert.equal(code, 0);
    assert.equal((await dev.call("getState")).kernel.pid, dev.kernel.pid);
    assert.equal((await dev.call("stopKernel")).kernel.state, "stopped");
    assert((await inspectEndpoint(normal.config)).healthy);
    assert.equal((await normal.call("getState")).kernel.pid, normal.kernel.pid);
    const restarted = await dev.call("startKernel");
    assert.notEqual(restarted.kernel.pid, dev.kernel.pid);
    const again = await dev.call("restartKernel");
    assert.notEqual(again.kernel.pid, restarted.kernel.pid);
    assert((await topics(dev)).some(t => t.workspaceRoot === b));
    assert.deepEqual(fs.readFileSync(authPath), auth);
    assert.deepEqual(fs.readFileSync(daily.DASHBEAR_KERNEL_CONFIG), before);
    assert.equal((await normal.call("getState")).kernel.pid, normal.kernel.pid);
    await normal.call("stopKernel");
    assert((await inspectEndpoint(dev.config)).healthy);
    assert.equal((await dev.call("getState")).kernel.pid, again.kernel.pid);
    await dev.call("stopKernel");
    console.log("Duplicate launch, stop, start, restart, persisted development topic and reverse stop isolation OK");
  } finally {
    for (const file of configs) {
      const files = runtimePaths(file);
      if (fs.existsSync(files.directory)) fs.writeFileSync(files.stopped, "test cleanup");
    }
    for (const p of processes) if (p.connected) p.send({ name: "quit" }, () => {});
    for (let i = 0; i < 80 && processes.some(p => p.exitCode === null); i++) await delay(100);
    for (const child of processes) if (child.exitCode === null) child.kill();
    for (let i = 0; i < 40 && processes.some(p => p.exitCode === null && !p.signalCode); i++) await delay(100);
    for (const file of configs) {
      for (let i = 0; i < 60 && processAlive((await readJson(runtimePaths(file).lock))?.pid); i++) await delay(100);
      assert(!processAlive((await readJson(runtimePaths(file).lock))?.pid));
    }
    for (const [dir, parent] of [[temp, os.tmpdir()], [source, scratch]]) {
      assert.equal(path.dirname(fs.realpathSync(dir)), fs.realpathSync(parent));
      try { await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 250 }); }
      catch (error) { console.error("Temporary fixture cleanup failed", error.message); process.exitCode = 1; }
    }
  }
}

if (process.versions.electron) electronFixture();
else test().catch(error => { console.error(error); process.exitCode = 1; });
