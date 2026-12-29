// Optional fixture for the 0.1.0 -> current pilot. Only a local HTTP server and a disposable config.
const assert = require("node:assert/strict");
const { createHash, generateKeyPairSync, sign } = require("node:crypto");
const { createRequire } = require("node:module");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const os = require("node:os");
const { root } = require("./channel.cjs");
const old = path.resolve(process.argv[2]);
const [next] = require("../official-plugins.v1.json").plugins;
const asset = path.resolve(process.argv[3]);
const prior = { ...next, version: "0.1.0", source: "release/plugins/dashbear-plugin-literature-0.1.0.tar.gz",
  sha256: "6b02f3a812108c1bb9c91eebaa1646d033f53b80e00472dec341df9bfc687d6e" };

async function test() {
  assert.equal(createHash("sha256").update(fs.readFileSync(old)).digest("hex"), prior.sha256);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dashbear-pilot-"));
  const load = createRequire(path.join(dir, "test.cjs"));
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const remote = { ...next, file: path.basename(next.source) };
  const desktop = { version: "0.1.1", file: "DashBear-Setup-0.1.1-x64.exe", size: 1024,
    sha512: createHash("sha512").update("unused").digest("base64") };
  const requests = [];
  let corrupt = false;
  const server = http.createServer((req, res) => {
    requests.push(req.url);
    if (req.url === "/dashbear-win-x64.json") {
      const bytes = Buffer.from(JSON.stringify({ schemaVersion: 1, desktop, plugins: [remote] }));
      res.end(JSON.stringify({ payload: bytes.toString("base64"), signature: sign(null, bytes, privateKey).toString("base64") }));
    } else if (req.url === "/" + remote.file) {
      if (corrupt) res.end("corrupt");
      else fs.createReadStream(asset).pipe(res);
    } else res.writeHead(404).end();
  });
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const channel = { publicKey, preview: true, base: "http://127.0.0.1:" + server.address().port + "/" };
    Object.assign(process.env, { HOME: dir, USERPROFILE: dir, LOCALAPPDATA: dir, APPDATA: dir,
      DASHBEAR_HOME: path.join(dir, ".dashbear"),
      DASHBEAR_KERNEL_CONFIG: path.join(dir, "config.json"), DASHBEAR_NODE_EXE: process.execPath });
    process.env.PATH = [path.join(dir, ".local", "bin"), path.dirname(process.execPath),
      process.platform === "win32" ? path.join(process.env.SystemRoot, "System32") : "/usr/bin"].join(path.delimiter);
    fs.writeFileSync(process.env.DASHBEAR_KERNEL_CONFIG, JSON.stringify({ callers: [{}], plugins: { paths: [], enabled: [] } }));
    for (const p of ["desktop/lib", "shared", "scripts/official-plugins.mjs", "packages/plugin-sdk/src/layer1.cjs"]) {
      fs.cpSync(path.join(root, p), path.join(dir, p), { recursive: true });
    }
    fs.mkdirSync(path.join(dir, "distribution"));
    fs.mkdirSync(path.join(dir, "release/plugins"), { recursive: true });
    fs.copyFileSync(old, path.join(dir, prior.source));
    fs.writeFileSync(path.join(dir, "distribution/official-plugins.v1.json"), JSON.stringify({ schemaVersion: 1, plugins: [prior] }));
    const config = load("./desktop/lib/config.cjs");
    const managed = load("./desktop/lib/managed-plugins.cjs");
    const { createWindowsUpdater } = load("./desktop/lib/windows-update.cjs");
    const initial = await managed.stage(await managed.plan(undefined, desktop.version), channel);
    await managed.switchRegistration(initial);
    const cli = () => {
      const name = "dashbear-literature";
      const { execFileSync } = require("node:child_process");
      const args = process.platform === "win32" ? ["/d", "/c", name + ".cmd", "--version"] : ["--version"];
      const exe = process.platform === "win32" ? process.env.ComSpec : name;
      return JSON.parse(execFileSync(exe, args, { cwd: dir, windowsHide: true, encoding: "utf8" })).version;
    };
    await managed.installCommand(initial);
    assert.equal(cli(), prior.version);
    const kernel = { async refresh() { return { state: "stopped" }; } };
    let quits = 0;
    const create = () => createWindowsUpdater(dir, { directory: dir, current: desktop.version, channel,
      kernel: () => kernel, publish() {}, idle() {}, notify() {}, quit() { quits++; }, relaunch() {} });
    const update = create();
    await update.start();
    await update.perform("auto-off");
    remote.minHostVersion = "0.4.0";
    assert.equal((await update.perform("check")).plugin.action, "none");
    remote.minHostVersion = desktop.version;
    const check = await update.perform("check");
    assert.equal(check.plugin.current, prior.version);
    assert.equal(check.plugin.action, "update");
    assert.equal(check.available, false);
    assert.equal(requests.filter(url => url.endsWith(".gz")).length, 0);
    corrupt = true;
    assert.match((await update.perform("install-plugin")).error, /SHA-256/);
    assert.equal(quits, 0);
    assert.deepEqual(await config.readPluginRegistration(), initial.after);
    corrupt = false;
    assert.equal((await update.perform("install-plugin")).error, "");
    update.cancel();
    assert.deepEqual(await config.readPluginRegistration(), initial.after);
    assert.equal((await update.perform("install-plugin")).error, "");
    await update.activate();
    const resumed = create();
    await resumed.resume();
    assert.equal(resumed.snapshot().error, "");
    const installed = await config.readPluginRegistration();
    assert.equal(installed.managed.literature.version, next.version);
    assert.equal(cli(), next.version);
    console.log("Plugin CLI follows successful registration", prior.version, next.version);
    assert.ok(fs.existsSync(initial.after.paths[0]));
    assert.equal(installed.paths.length, 1);
    assert.deepEqual(installed.enabled, ["literature"]);
    assert.equal(requests.some(p => p.endsWith(".exe") || p.endsWith(".yml")), false);
    console.log("Plugin-only upgrade", prior.version, "->", next.version, "OK. No desktop download.");
    console.log("Incompatible release skipped, invalid bytes rejected, editor cancellation and previous files preserved.");
    // Simulate a failed plugin health check after the registration rename.
    const { transition } = load("./desktop/lib/windows-lifecycle.cjs");
    const rollback = transition(dir, dir, desktop.version);
    const change = { ...initial, before: installed };
    await rollback.handoff(kernel, { plugin: change, launch() {} });
    load("./desktop/lib/plugins.cjs").listPlugins = async () => [];
    await assert.rejects(rollback.resume(kernel), /未能加载/);
    assert.deepEqual(await config.readPluginRegistration(), installed);
    assert.equal(cli(), next.version);
    const existing = path.join(dir, ".local", "bin", "dashbear-literature.exe");
    if (process.platform === "win32") {
      fs.writeFileSync(existing, "existing command");
      assert.match(await managed.installCommand(change), /保留已有命令/);
      assert.equal(fs.readFileSync(existing, "utf8"), "existing command");
    }
    console.log("Failed plugin health check restored the previous registration.");
  } finally {
    server.closeAllConnections();
    server.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}
test().catch(error => { console.error(error); process.exitCode = 1; });
