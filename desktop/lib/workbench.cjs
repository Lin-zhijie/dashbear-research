const { createShells } = require("./workbench-shell.cjs");
function registerWorkbench({ app, ipcMain }, window, lookup) {
  const shells = createShells();
  const streams = new Map();
  function valid(event) {
    const wc = window()?.webContents;
    return wc && !wc.isDestroyed() && event.sender === wc && event.senderFrame === wc.mainFrame;
  }
  const release = (token) => {
    const stream = streams.get(token);
    streams.delete(token);
    stream?.stop?.();
  };
  const clear = () => {
    for (const token of streams.keys()) release(token);
  };
  app.on("before-quit", () => { clear(); shells.dispose(); });
  ipcMain.on("desk:terminal", (event, token, data) => {
    if (valid(event)) streams.get(token)?.write?.(data);
  });
  ipcMain.handle("desk:request", async (event, op, d = {}) => {
    if (!valid(event)) throw Error("仅限桌面主窗口使用");
    if (op === "release") return release(d.token);
    if (op === "attach") {
      const { token } = d;
      if (!token || typeof token !== "string" || streams.has(token)) throw Error("无效连接");
      const channel = shells.attach(d, frame => {
        if (!event.sender.isDestroyed()) event.sender.send("desk:frame", token, frame);
      });
      streams.set(token, channel);
      return;
    }
    if (op === "close") return shells.close(d);
    if (op !== "list" && op !== "create") throw Error("未知操作");
    if (op === "create" && d.kind !== "shell") throw Error("终端仅支持 Shell");
    const topic = await lookup(d.topic);
    if (!valid(event)) throw Error("窗口已切换");
    return op === "list" ? shells.list(topic) : shells.create(topic);
  });
  app.on("browser-window-created", (_, win) => {
    win.webContents.on("render-process-gone", clear);
    win.webContents.on("destroyed", clear);
    win.webContents.on("did-start-navigation", (_e, _url, inPlace, main) => {
      if (main && !inPlace) clear();
    });
  });
}
module.exports = { registerWorkbench };
