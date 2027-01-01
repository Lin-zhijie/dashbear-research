// node scripts/workspace-windows-smoke.cjs — real hidden Electron, no kernel or installed profile.
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { setTimeout: wait } = require("node:timers/promises");

if (!process.versions.electron) {
  const dir = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "dashbear-windows-"));
  try {
    fs.writeFileSync(path.join(dir, "index.html"), '<!doctype html><body>owner</body>');
    fs.copyFileSync(path.resolve(__dirname, "../desktop/renderer-src/public/plugin-frame.js"), path.join(dir, "plugin-frame.js"));
    const result = require("node:child_process").spawnSync(require("electron"), [
      "--user-data-dir=" + path.join(dir, "profile"), "--disable-gpu", "--disable-background-networking", __filename, dir,
    ], { windowsHide: true, encoding: "utf8", timeout: 20000 });
    process.stdout.write(result.stdout || "");
    assert.equal(result.status, 0, result.stderr + (result.error || ""));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 250 });
  }
} else {
  const { app, BrowserWindow } = require("electron");
  const { bindWorkspaceWindows, titleBarOptions } = require("../desktop/lib/workspace-windows.cjs");
  const dir = process.argv.at(-1);
  app.on("window-all-closed", () => {});
  app.whenReady().then(async () => {
    assert.equal(path.resolve(app.getPath("userData")), path.resolve(dir, "profile"));
    const main = new BrowserWindow({ show: false, ...titleBarOptions(), webPreferences: {
      preload: path.resolve(__dirname, "../desktop/preload.cjs"), sandbox: true,
      contextIsolation: true, nodeIntegration: false, webviewTag: true, backgroundThrottling: false,
    } });
    const owner = main.webContents;
    const js = source => owner.executeJavaScript(source, true);
    const windows = bindWorkspaceWindows(main, { hidden: true, showMain: () => assert.fail("unexpected focus") });
    await main.loadFile(path.join(dir, "index.html"));
    assert.equal(await js(`
      window.api = dashbear.windows;
      window.closing = [];
      window.off = api.onClose(key => closing.push(key));
      api.reserve("main") === "" &&
      open("about:blank", "unreserved") === null &&
      open("https://example.invalid/", api.reserve("external")) === null &&
      open("about:blank", api.reserve("features"), "width=666") === null
    `), true);
    const created = once(owner, "did-create-window");
    assert.equal(await js(`
      window.token = api.reserve("editor", 125, 140);
      window.child = open("about:blank", token);
      child.opener = null;
      child.name = "";
      child.document.body.innerHTML = "<textarea></textarea>";
      child.document.querySelector("textarea").value = "unsaved";
      !child.dashbear && !child.require && !child.opener &&
      !open("about:blank", token) && !child.open("about:blank") && !api.reserve("editor")
    `), true);
    const [child] = await created;
    assert.equal(BrowserWindow.getAllWindows().length, 2);
    assert.equal(child.isVisible(), false);
    assert.equal(child.webContents.getLastWebPreferences().webviewTag, false);
    assert.equal(child.webContents.getLastWebPreferences().sandbox, true);
    if (process.platform === "win32") {
      for (const colors of [
        { color: "#16161a", symbolColor: "#ededf1" },
        { color: "#f5f5f5", symbolColor: "#242426" },
      ]) {
        assert.equal(windows.applyTitleBarTheme(colors).applied, true);
        assert.equal(await js('child.document.querySelector("textarea").value'), "unsaved");
      }
    }
    // Keep the iframe itself alive, including edits unknown to the shell.
    assert.equal(await js(`(async () => {
      window.framesApi = dashbear.workspaceFrames;
      window.frameId = framesApi.reserve();
      window.surface = open("about:blank", frameId);
      surface.name = "";
      surface.opener = null;
      const script = surface.document.createElement("script");
      script.src = new URL("plugin-frame.js", location.href).href;
      await new Promise((ok, fail) => {
        script.onload = ok; script.onerror = fail; surface.document.head.append(script);
      });
      window.plugin = surface.document.createElement("iframe");
      plugin.srcdoc = "<textarea></textarea><script>onmessage = e => { if (e.source === parent) parent.postMessage(document.querySelector('textarea').value, '*'); }</script>";
      await new Promise(ok => { plugin.onload = ok; surface.document.body.append(plugin); });
      plugin.contentDocument.querySelector("textarea").value = "plugin draft";
      framesApi.place(frameId, "editor", { x: 10, y: 10, width: 410, height: 320 });
      return !surface.dashbear && !surface.require && !surface.open("about:blank");
    })()`), true);
    const view = child.contentView.children.find(item => item.webContents && item.webContents !== child.webContents);
    assert.ok(view);
    const navigation = once(child.webContents, "will-navigate");
    await js('child.location.href = "https://example.invalid/"');
    await navigation;
    windows.hide();
    assert.equal(await js('api.reserve("hidden")'), "");
    windows.restore();
    child.close();
    for (let i = 0; i < 50 && !(await js("closing.length")); i++) await wait(20);
    assert.deepEqual(await js("closing"), ["editor"]);
    assert.equal(child.isDestroyed(), false);
    await js('window.onbeforeunload = event => { event.preventDefault(); event.returnValue = ""; }; true');
    const cancelled = once(owner, "will-prevent-unload");
    main.close();
    await cancelled;
    assert.equal(await js('child.document.querySelector("textarea").value'), "unsaved");
    const closed = once(child, "closed");
    await js(`
      document.body.appendChild(child.document.querySelector("textarea"));
      api.release("editor");
    `);
    await closed;
    assert.equal(await js('document.querySelector("textarea").value'), "unsaved");
    assert.ok(main.contentView.children.includes(view));
    assert.equal(await js(`new Promise(ok => {
      surface.onmessage = e => { if (e.source === plugin.contentWindow) ok(e.data); };
      surface.sendToPluginFrame(plugin, "read");
    })`), "plugin draft");
    assert.equal(windows.hasChildren(), false);
    assert.equal(await js('off(); !!open("about:blank", api.reserve("editor"))'), true);
    owner.once("will-prevent-unload", event => event.preventDefault());
    const finished = once(main, "closed");
    main.close();
    await finished;
    assert.equal(windows.hasChildren(), false);
    console.log("Electron", process.versions.electron, "workspace windows passed");
    app.exit(0);
  }).catch(error => { console.error(error); app.exit(1); });
}
