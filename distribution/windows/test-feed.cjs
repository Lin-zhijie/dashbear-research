// Real NSIS metadata selection, download and digest verification. Never starts the installer.
const assert = require("node:assert/strict");
const path = require("node:path");
const os = require("node:os");
const fs = require("node:fs");
const http = require("node:http");
const { createRequire } = require("node:module");
const { output } = require("./channel.cjs");
const resources = path.join(output, "win-unpacked/resources");
const load = createRequire(path.join(resources, "app/distribution/windows/package.json"));
const { NsisUpdater } = load("electron-updater");
const { ElectronHttpExecutor } = load("electron-updater/out/electronHttpExecutor");
const { fetchFeed, download, verifyInstaller, configureCache } = load("../../desktop/lib/windows-update.cjs");
const { verify } = load("../../desktop/lib/release-feed.cjs");
const channel = load("../windows-channel.json");

async function test() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "dashbear-local-feed-"));
  const requests = [];
  const server = http.createServer((req, res) => {
    const name = new URL(req.url, "http://127.0.0.1").pathname.slice(1);
    if (!/^(dashbear-win-x64\.json|latest\.yml|DashBear-Setup-[\d.]+-x64\.exe)$/.test(name)) {
      res.writeHead(404).end();
      return;
    }
    requests.push(name);
    const file = path.join(output, name);
    res.writeHead(200, { "Content-Length": fs.statSync(file).size });
    fs.createReadStream(file).pipe(res);
  });
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const url = "http://127.0.0.1:" + server.address().port + "/";
    const envelope = await fetchFeed({ ...channel, githubBeta: false, preview: true, base: url });
    const feed = verify(envelope, channel);
    assert.throws(() => verify({ ...envelope, payload: "AA==" }, channel), /签名/);
    assert.deepEqual(requests, ["dashbear-win-x64.json"]);
    console.log("Signed feed accepted. Tampered feed rejected. No installer download during check.");
    const updater = new NsisUpdater(undefined, {
      version: "0.0.1", name: "DashBear", isPackaged: true,
      appUpdateConfigPath: path.join(resources, "app-update.yml"), userDataPath: home, baseCachePath: home,
      async whenReady() {}, onQuit() {}, quit() { throw Error("must not install"); },
    });
    updater.logger = null;
    configureCache(updater, { DASHBEAR_HOME: home });
    updater.httpExecutor = new ElectronHttpExecutor();
    updater.httpExecutor.createRequest = (options, callback) => {
      assert.equal(options.hostname, "127.0.0.1");
      return http.request(options, callback);
    };
    updater.disableDifferentialDownload = true;
    updater.setFeedURL({ provider: "generic", url });
    await assert.rejects(download(updater, { ...feed.desktop, sha512: "wrong" }, () => {}), /元数据/);
    assert.ok(requests.every(p => !p.endsWith(".exe")));
    const installer = await download(updater, feed.desktop, () => {});
    assert.ok(installer.startsWith(path.join(home, "cache") + path.sep));
    await verifyInstaller(installer, feed.desktop);
    assert.equal(requests.filter(p => p.endsWith(".exe")).length, 1);
    assert.equal(updater.autoInstallOnAppQuit, false);
    console.log("NSIS updater, metadata rejection, full local download and SHA-512 OK. Bytes", feed.desktop.size);
    console.log("Requests", requests.join(", "));
  } finally {
    server.closeAllConnections();
    server.close();
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 });
  }
}
test().catch(error => { console.error(error); process.exitCode = 1; });
