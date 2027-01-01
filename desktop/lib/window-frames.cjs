const { randomUUID } = require("node:crypto");

// A plugin's iframe never leaves its original document. The workbench owns
// that document and moves its native surface between the registered windows.
function bindWindowFrames(main, children, { WebContentsView } = require("electron")) {
  const owner = main.webContents;
  const trusted = event => event.sender === owner && event.senderFrame === owner.mainFrame;
  const frames = new Map();
  let pending;

  owner.ipc.on("workspace-frame:reserve", event => {
    if (!trusted(event)) {
      event.returnValue = "";
      return;
    }
    pending = { id: randomUUID(), expires: Date.now() + 5000 };
    event.returnValue = pending.id;
  });

  function handleOpen({ frameName, url, features, postBody }) {
    if (!pending || pending.id !== frameName) return;
    const { id, expires } = pending;
    pending = undefined;
    if (expires < Date.now() || url !== "about:blank" || features || postBody) return { action: "deny" };
    return {
      action: "allow",
      overrideBrowserWindowOptions: {
        show: false,
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false },
      },
      createWindow({ webContents, webPreferences }) {
        const view = new WebContentsView({ webContents, webPreferences });
        const wc = view.webContents;
        wc.setWindowOpenHandler(() => ({ action: "deny" }));
        wc.on("will-navigate", event => event.preventDefault());
        wc.on("will-attach-webview", event => event.preventDefault());
        wc.once("destroyed", () => frames.delete(id));
        view.setVisible(false);
        main.contentView.addChildView(view);
        frames.set(id, { view, host: main });
        return wc;
      },
    };
  }

  owner.ipc.on("workspace-frame:place", (event, id, key, bounds) => {
    if (!trusted(event)) return;
    const frame = frames.get(id);
    if (!frame) return;
    const { view } = frame;
    const host = key === "main" ? main : children.get(key);
    if (!host || host.isDestroyed() || !bounds) return view.setVisible(false);
    const { x, y, width, height } = bounds;
    if (![x, y, width, height].every(n => Number.isFinite(n) && n >= 0 && n <= 100000)
        || width < 1 || height < 1) return view.setVisible(false);
    if (frame.host !== host) {
      host.contentView.addChildView(view);
      frame.host = host;
    }
    const scale = host.webContents.getZoomFactor();
    const dip = value => Math.round(value * scale);
    if (view.webContents.getZoomFactor() !== scale) view.webContents.setZoomFactor(scale);
    view.setBounds({ x: dip(x), y: dip(y), width: dip(x + width) - dip(x), height: dip(y + height) - dip(y) });
    view.setVisible(true);
  });

  function park(child) {
    for (const frame of frames.values()) {
      if (frame.host !== child) continue;
      frame.view.setVisible(false);
      main.contentView.addChildView(frame.view);
      frame.host = main;
    }
  }

  function release(id) {
    if (pending?.id === id) pending = undefined;
    const frame = frames.get(id);
    if (!frame) return;
    frames.delete(id);
    if (!frame.host.isDestroyed()) frame.host.contentView.removeChildView(frame.view);
    if (!frame.view.webContents.isDestroyed()) frame.view.webContents.close();
  }

  owner.ipc.on("workspace-frame:release", (event, id) => {
    if (trusted(event)) release(id);
  });

  return { handleOpen, park, clear() {
    pending = undefined;
    for (const id of frames.keys()) release(id);
  } };
}

module.exports = { bindWindowFrames };
