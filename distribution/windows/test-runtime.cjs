// Run with the installed Node runtime. No GUI, real home directory, registration or standard port.
const assert = require("node:assert/strict");
const { createRequire } = require("node:module");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");
const { execFileSync } = require("node:child_process");
const root = path.resolve(process.argv[2] || "release/windows/win-unpacked/resources/app");
const load = createRequire(path.join(root, "package.json"));

async function main() {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "dashbear-win-test-"));
  const node = path.join(root, "runtime/node.exe");
  assert.equal(process.execPath.toLowerCase(), node.toLowerCase());
  Object.assign(process.env, {
    NODE_PATH: "", USERPROFILE: home, HOME: home, LOCALAPPDATA: home, APPDATA: home, TMP: home, TEMP: home,
    DASHBEAR_USER_DATA_DIR: home, DASHBEAR_NODE_EXE: node, PATH: path.join(process.env.SystemRoot, "System32"),
    DASHBEAR_LITERATURE_CONFIG: path.join(home, "literature.json"),
    DASHBEAR_LITERATURE_GUIDANCE_OVERRIDES_PATH: path.join(home, "guide.json"),
  });
  delete process.env.DASHBEAR_KERNEL_CONFIG;
  delete process.env.DASHBEAR_HOME;
  const config = load("./desktop/lib/config.cjs");
  const runtime = load("./desktop/lib/kernel-runtime.cjs");
  const { KernelProcess } = load("./desktop/lib/kernel-process.cjs");
  const { listTools, resetClients } = load("./desktop/lib/mcp-client.cjs");
  const managed = load("./desktop/lib/managed-plugins.cjs");
  const plugins = load("./desktop/lib/plugins.cjs");
  const updates = load("./desktop/lib/windows-update.cjs");
  const { version } = load("./package.json");
  const kernel = new KernelProcess(root);
  const prefs = path.join(home, "manager");
  const create = relaunch => updates.createWindowsUpdater(root, { directory: prefs, kernel: () => kernel,
    publish() {}, notify() {}, idle() {}, quit(action) { assert.equal(action, "windows-install"); }, relaunch });
  let summary;
  try {
    const tcp = net.createServer();
    await new Promise(resolve => tcp.listen(0, "127.0.0.1", resolve));
    const port = tcp.address().port;
    await new Promise(resolve => tcp.close(resolve));
    const file = await config.ensureLocalConfig(root);
    assert.equal(file, path.join(home, ".dashbear", "research-kernel", "config.json"));
    const raw = JSON.parse(await fs.readFile(file, "utf8"));
    raw.port = port;
    raw.plugins = { paths: [], enabled: [] };
    await fs.writeFile(file, JSON.stringify(raw));
    summary = await config.getConfigSummary();
    const tools = async () => {
      const { endpoint, token } = await config.getRuntimeCredentials();
      return (await listTools(endpoint, token)).map(t => t.name);
    };
    assert.equal((await kernel.initialize(summary)).state, "running");
    assert.ok(!(await tools()).includes("literature_get_guidance"));
    const cli = execFileSync(path.join(root, "dist/cli/dashbear.exe"), ["--version"],
      { cwd: home, encoding: "utf8", windowsHide: true });
    assert.ok(cli.includes(version), cli);
    const credentials = await config.getRuntimeCredentials({ agentOnly: true });
    const doctor = JSON.parse(execFileSync(path.join(root, "dist/cli/dashbear.exe"), ["doctor", "--json"], {
      cwd: home, encoding: "utf8", windowsHide: true,
      env: { ...process.env, DASHBEAR_KERNEL_URL: credentials.endpoint, DASHBEAR_KERNEL_TOKEN: credentials.token },
    }));
    assert.equal(doctor.ok, true);
    assert.equal(doctor.version, version);
    assert.deepEqual(doctor.missing, []);
    console.log("CLI doctor OK", doctor.commands, "commands");
    console.log("Bundled Node, SQLite, CLI " + version + ", MCP and empty plugin selection OK");
    let restarted = false;
    const updater = create(() => { restarted = true; });
    await updater.start();
    await updater.perform("auto-off");
    assert.equal(updater.snapshot().plugin.action, "install");
    const prepared = await updater.perform("install-plugin");
    assert.equal(prepared.error, "");
    assert.deepEqual((await config.getConfigSummary()).plugins.paths, []);
    assert.equal(kernel.state, "running");
    await resetClients();
    await updater.activate();
    assert.equal(restarted, true);
    assert.equal(kernel.state, "stopped");
    const next = create();
    await next.resume();
    assert.equal(next.snapshot().error, "");
    await next.start();
    assert.equal(next.snapshot().autoCheck, false);
    assert.equal(next.snapshot().plugin.action, "none");
    assert.match(next.snapshot().plugin.cli, /命令行已就绪/);
    const command = path.join(home, ".local/bin/dashbear-literature.cmd");
    const pluginVersion = execFileSync(process.env.ComSpec, ["/d", "/c", "dashbear-literature.cmd", "--version"], {
      cwd: path.dirname(command), encoding: "utf8", windowsHide: true,
    });
    assert.equal(JSON.parse(pluginVersion).version, next.snapshot().plugin.current);
    console.log("Fresh CLI with packaged Node and no system Node OK", next.snapshot().plugin.current);
    assert.equal(kernel.state, "running");
    summary = await config.getConfigSummary();
    const role = (await plugins.expertSources(summary.plugins.enabled, { pluginPaths: summary.plugins.paths }))[0];
    assert.ok(role.ready && role.manifest.id === "literature");
    assert.ok((await tools()).includes("literature_get_guidance"));
    console.log("Opt-in, restart, managed registration, expert, plugin MCP and persisted preferences OK");
    const rawInstalled = await config.readPluginRegistration();
    const disabled = { ...rawInstalled, enabled: [] };
    assert.ok(managed.registration(disabled, "literature").note);
    assert.ok(managed.registration({ paths: rawInstalled.paths }, "literature").note);
    await resetClients();
    await kernel.stop(summary);
    const transition = load("./desktop/lib/windows-lifecycle.cjs").transition(root, prefs, version);
    await transition.handoff(kernel, { desktop: { version: "999.0.0" }, launch() {} });
    await assert.rejects(transition.resume(kernel), /版本未切换/);
    assert.equal(kernel.state, "stopped");
    assert.ok(await runtime.exists(runtime.runtimePaths(summary.configPath).stopped));
    assert.equal((await kernel.initialize(summary)).state, "running");
    console.log("Disabled and manual plugin paths protected, app launch auto-starts stopped kernel OK");
  } catch (error) {
    console.error(error.message, kernel.lastLogs.slice(-35).join("\n"));
    throw error;
  } finally {
    await resetClients();
    if (summary && summary.configPath.startsWith(home)) await kernel.stop(summary);
    await fs.rm(home, { recursive: true, force: true, maxRetries: 5 });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
