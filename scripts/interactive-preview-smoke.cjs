// node scripts/interactive-preview-smoke.cjs — hidden Electron, no kernel, user profile or server.
const path = require("node:path");
const fs = require("node:fs");
const assert = require("node:assert/strict");
const root = path.resolve(__dirname, "..");

async function runFixture() {
  const dir = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "dashbear-html-test-"));
  try {
    const shell = fs.readFileSync(path.join(root, "desktop/renderer-src/index.html"), "utf8");
    fs.writeFileSync(path.join(dir, "index.html"), shell
      .replace(/<link rel="icon"[^>]+>/, '<link rel="stylesheet" href="./test.css">')
      .replace("/main.tsx", "./test.js"));
    // This fixture uses neither the PDF worker nor the speech worklet resolved by Vite.
    fs.writeFileSync(path.join(dir, "worker.js"), "export default class {}");
    await require("esbuild").build({
      plugins: [{ name: "speech-worklet", setup(build) {
        build.onResolve({ filter: /speech-worklet\.js\?worker&url$/ }, () => ({ path: path.join(dir, "worker.js") }));
      } }],
      alias: { "pdfjs-dist/build/pdf.worker.min.mjs?worker&inline": path.join(dir, "worker.js") },
      entryPoints: [path.join(__dirname, "interactive-preview-fixture.jsx")],
      bundle: true, format: "esm", target: "es2022", outfile: path.join(dir, "test.js"),
      define: { "process.env.NODE_ENV": '"production"' },
      loader: { ".woff2": "empty", ".ttf": "empty", ".woff": "empty", ".svg": "empty", ".png": "empty" },
      logLevel: "error",
    });
    const result = require("node:child_process").spawnSync(require("electron"), [
      "--user-data-dir=" + path.join(dir, "profile"), "--disable-gpu", "--disable-background-networking", __filename, dir,
    ], { windowsHide: true, encoding: "utf8", timeout: 30000 });
    process.stdout.write(result.stdout || "");
    assert.equal(result.status, 0, result.stderr + (result.error || ""));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 250 });
  }
}

if (!process.versions.electron) {
  void runFixture();
} else {
  const electron = require("electron");
  const { app, BrowserWindow, ipcMain, webContents } = electron;
  const { setTimeout: wait } = require("node:timers/promises");
  const { readTopicFile } = require("../desktop/lib/run-documents.cjs");
  const dir = process.argv.at(-1);
  app.whenReady().then(async () => {
    assert.equal(path.resolve(app.getPath("userData")), path.resolve(dir, "profile"));
    const win = new BrowserWindow({ show: false, width: 1200, height: 800, webPreferences: {
      preload: path.join(root, "desktop/preload.cjs"), sandbox: true, contextIsolation: true,
      nodeIntegration: false, webviewTag: true, backgroundThrottling: false,
    } });
    const browser = require("../desktop/lib/browser-ipc.cjs").registerBrowser({
      electron, getWindow: () => win, getKernelUrl: () => "http://127.0.0.1:29181",
    });
    browser.bind(win);
    const calls = [];
    ipcMain.handle("chat:request", (_, op, data) => { calls.push([op, data]); return {}; });
    fs.writeFileSync(path.join(dir, "example.htm"), '<!doctype html><button onclick="this.textContent=42">file</button>');
    let reads = 0;
    ipcMain.handle("manager:read-topic-file", (_, request) => {
      reads++;
      return readTopicFile(dir, request.relativePath);
    });
    ipcMain.handle("manager:list-topic-files", () => []);
    const js = source => win.webContents.executeJavaScript(source);
    win.webContents.on("console-message", e => { if (e.level === "error") console.error(e.message); });
    const until = async expression => {
      for (let i = 0; i < 100; i++) {
        if (await js(expression)) return;
        await wait(50);
      }
      throw Error(expression + " / " + await js("document.body.innerText.slice(0,400)"));
    };
    const id = selector => js('document.querySelector(' + JSON.stringify(selector) +
      ')?.contentDocument?.querySelector("webview")?.getWebContentsId()');
    const start = Date.now();
    await win.loadFile(path.join(dir, "index.html"));
    await until("document.querySelector('.db-html-holder') && !document.querySelector('.db-html-hint')");
    const original = await id(".db-html-holder");
    const ready = Date.now();
    const guest = webContents.fromId(original);
    const frame = guest.mainFrame.frames[0];
    assert.equal(await frame.executeJavaScript("window.origin"), "null");
    assert.equal(await frame.executeJavaScript("typeof RTCPeerConnection"), "undefined");
    assert.equal(await frame.executeJavaScript("typeof require + typeof window.dashbear"), "undefinedundefined");
    assert.equal(await frame.executeJavaScript("try { parent.document; false } catch { true }"), true);
    assert.equal(await frame.executeJavaScript("fetch('https://example.invalid/').then(()=>false,()=>true)"), true);
    await frame.executeJavaScript("document.querySelector('button').click()");
    await until("document.body.innerText.includes('引用选择')");
    assert.equal(await js("document.querySelector('textarea').value"), "draft");
    await js("document.querySelector('[aria-label=放大到右栏]').click()");
    await until("document.querySelector('.is-expanded .db-html-holder')");
    assert.equal(await id(".is-expanded .db-html-holder"), original);
    assert.equal(await frame.executeJavaScript("document.querySelector('button').textContent"), "上海");
    assert.match(await js("position()"), /交互预览.*answer/);
    assert.doesNotMatch(await js("position()"), /上海/);
    await js("button('.is-expanded','引用选择').click()");
    await until("document.querySelector('textarea').value.includes('上海')");
    assert.match(await js("document.querySelector('textarea').value"), /^draft\n.*\n> 上海/);
    await js("button('.is-expanded','回到原消息').click()");
    await until("document.querySelector('.is-inline .db-html-holder') && window.returned==='answer'");
    assert.equal(await id(".is-inline .db-html-holder"), original);
    assert.equal(await frame.executeJavaScript("document.querySelector('button').textContent"), "上海");
    const repeat = Date.now();
    for (let i = 0; i < 3; i++) {
      await js("document.querySelector('[aria-label=放大到右栏]').click()");
      await until("document.querySelector('.is-expanded .db-html-holder')");
      assert.equal(await id(".is-expanded .db-html-holder"), original);
      await js("button('.is-expanded','回到原消息').click()");
      await until("document.querySelector('.is-inline .db-html-holder')");
      assert.equal(await id(".is-inline .db-html-holder"), original);
    }
    const done = Date.now();
    await js("openFile()");
    await until("document.querySelector('.is-file .db-html-holder') && !document.querySelector('.is-file .db-html-hint')");
    const file = webContents.fromId(await id(".is-file .db-html-holder")).mainFrame.frames[0];
    assert.equal(await file.executeJavaScript("document.querySelector('button').click();document.body.innerText"), "42");
    await js("button('.db-files','源码').click()");
    await until("document.querySelector('.db-files .cm-content') && !document.querySelector('.is-file')");
    await js("button('.db-files','交互预览').click()");
    await until("document.querySelector('.is-file .db-html-holder') && !document.querySelector('.is-file .db-html-hint')");
    assert.equal(calls.some(([op]) => /send|queue|steer/i.test(op)), false);
    assert.equal(await js("JSON.stringify(localStorage).includes('上海')"), false);
    assert.equal(reads, 1);
    console.log("Fixture load to ready:", ready - start, "ms. Three round trips:", done - repeat,
      "ms. File reads including source/preview switch:", reads);
    console.log("Passed: offline script, opaque origin, blocked fetch, live expansion and return, explicit draft, file preview and source.");
    win.destroy();
    app.exit(0);
  }).catch(e => { console.error(e.stack); app.exit(1); });
}
