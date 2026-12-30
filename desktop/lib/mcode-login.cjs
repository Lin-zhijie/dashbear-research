// Only the workbench's top frame can request a device login. The official CLI
// owns the OAuth exchange and writes its own credentials in the isolated home.
const { spawn } = require("node:child_process");
const { stripVTControlCharacters } = require("node:util");
const { invocation, binary } = require("./chat/transport.cjs");
const { accountState, checkProfile, mcodePaths, selectRegion } = require("./chat/mcode-home.cjs");

function officialPage(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !url.port &&
      /(^|\.)(minimax\.cn|minimaxi\.com|minimax\.io)$/.test(url.hostname);
  } catch { return false; }
}

function createMcodeLogin({ dir, guests, resolve = invocation, start = spawn, timeout = 600000 }) {
  let current;
  const status = async () => {
    const paths = mcodePaths(dir);
    checkProfile(paths);
    const { region, status } = accountState(paths.target);
    return { region, status, selected: await binary("mcode", dir) };
  };

  function cancel(owner, id) {
    if (owner === current?.owner && id === current?.id) current.stop("cancelled");
  }

  function login(owner, id, region) {
    if (current || typeof id !== "string" || !/^[a-f0-9-]{36}$/.test(id) || !["cn", "en"].includes(region))
      throw Error("登录请求无效或已有登录正在进行。");
    return new Promise(done => {
      let child, lease, attachTimer, buffer = "";
      const cancelled = () => stop("cancelled");
      const navigating = event => { if (event.isMainFrame && !event.isSameDocument) cancelled(); };
      const failed = () => stop("failed");
      const timer = setTimeout(() => stop("timeout"), timeout);
      const job = { owner, id, stop };
      current = job;
      owner.once("destroyed", cancelled);
      owner.once("render-process-gone", cancelled);
      owner.on("did-start-navigation", navigating);
      function stop(result) {
        if (current !== job) return;
        current = undefined;
        clearTimeout(timer);
        clearTimeout(attachTimer);
        owner.off("destroyed", cancelled);
        owner.off("render-process-gone", cancelled);
        owner.off("did-start-navigation", navigating);
        if (child && child.exitCode === null && !child.killed) child.kill();
        if (lease) guests.release(owner, lease);
        done(result);
      }
      function challenge(chunk) {
        if (current !== job || lease) return;
        buffer += chunk;
        if (buffer.length > 32768) return failed();
        const text = stripVTControlCharacters(buffer);
        const url = /^Open: ([^\s]+)\r?\n/m.exec(text)?.[1];
        const code = /^Code: ([A-Za-z0-9_-]{3,48})\r?\n/m.exec(text)?.[1];
        if (!url || !code) return;
        if (!officialPage(url)) return failed();
        try {
          const page = guests.acquireLogin(owner, { url, allowed: officialPage, onClose: cancelled, onFailure: failed });
          lease = page.lease;
          buffer = "";
          clearTimeout(attachTimer);
          owner.send("manager:mcode-challenge", { id, lease, partition: page.partition, code });
        } catch { failed(); }
      }
      async function run() {
        const { file, prefix, env } = await resolve("mcode", dir);
        if (current !== job) return;
        const home = mcodePaths(dir).target;
        if (!file || env.MINIMAX_DATA_DIR !== home || env.MAVIS_DATA_DIR !== home) return failed();
        const childEnv = { ...env, MAVIS_REGION: region, MCODE_DISABLE_TELEMETRY: "1" };
        for (const key of Object.keys(childEnv)) {
          if (/^(MCODE_OAUTH_|MAVIS_ACCESS_TOKEN$|MINIMAX_API_KEY$|MINIMAX_BASE_URL$|BROWSER$)/i.test(key))
            delete childEnv[key];
        }
        child = start(file, [...prefix, "login", "--no-browser", "--region", region === "cn" ? "cn" : "global"],
          { cwd: home, env: childEnv, windowsHide: true, shell: false, stdio: ["ignore", "ignore", "pipe"] });
        attachTimer = setTimeout(failed, 45000);
        child.once("error", failed);
        child.once("close", exit => {
          if (current !== job) return;
          try {
            if (exit !== 0 || accountState(home, region).status !== "signedIn") return failed();
            selectRegion(home, region);
            stop("signedIn");
          } catch { failed(); }
        });
        child.stderr.on("error", failed);
        child.stderr.setEncoding("utf8");
        child.stderr.on("data", challenge);
      }
      run().catch(failed);
    });
  }
  return { status, login, cancel, dispose: () => current?.stop("cancelled") };
}

function registerMcodeLogin({ app, ipcMain, getWindow, dir, guests }) {
  const auth = createMcodeLogin({ dir, guests });
  const handle = (method, action) => ipcMain.handle("manager:mcode-" + method, (event, ...args) => {
    const owner = getWindow()?.webContents;
    if (!owner || owner.isDestroyed() || event.sender !== owner || event.senderFrame !== owner.mainFrame)
      throw Error("请从 DashBear 的 Agent 管理操作。");
    return action(owner, ...args);
  });
  handle("status", auth.status);
  handle("login", auth.login);
  handle("cancel", auth.cancel);
  app.on("before-quit", auth.dispose);
}
module.exports = { registerMcodeLogin, createMcodeLogin, officialPage };
