const { randomUUID } = require("node:crypto");

// 主窗和独立窗共用同一条顶栏。Windows 只绘制右侧的原生窗口按钮。
function titleBarOptions(color = "#f5f5f5", symbolColor = "#242426") {
  return process.platform === "win32"
    ? { titleBarStyle: "hidden", titleBarOverlay: { color, symbolColor, height: 44 } }
    : {};
}

function normalizeOverlayColor(value) {
  return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value.trim())
    ? value.trim().toLowerCase()
    : null;
}

// Only the workbench owns a bridge. A detached document hosts the same renderer’s DOM.
function bindWorkspaceWindows(main, { icon, showMain, bindEditMenu, hidden = false }) {
  const owner = main.webContents;
  const children = new Map();
  const frames = require("./window-frames.cjs").bindWindowFrames(main, children);
  let titleBar = titleBarOptions();
  function applyTitleBarTheme(request) {
    if (!titleBar.titleBarOverlay || main.isDestroyed() || typeof main.setTitleBarOverlay !== "function") {
      return { applied: false, reason: "unsupported" };
    }
    const color = normalizeOverlayColor(request?.color);
    const symbolColor = normalizeOverlayColor(request?.symbolColor);
    if (!color || !symbolColor) return { applied: false, reason: "invalid-color" };
    // 既更新已打开的窗口，也让后来拆出的窗口直接以当前主题创建。
    titleBar = titleBarOptions(color, symbolColor);
    main.setTitleBarOverlay(titleBar.titleBarOverlay);
    for (const child of children.values()) {
      if (!child.isDestroyed()) child.setTitleBarOverlay(titleBar.titleBarOverlay);
    }
    return { applied: true };
  }

  let pending;
  let inTray = false;
  const trusted = event => event.sender === owner && event.senderFrame === owner.mainFrame;

  // The owner drives React and requestAnimationFrame even when only a detached
  // editor is visible. Restore the original scheduling policy when the group hides.
  const throttle = owner.backgroundThrottling;
  const visible = win => !win.isDestroyed() && win.isVisible() && !win.isMinimized();
  function syncThrottling() {
    if (!owner.isDestroyed() && throttle) {
      const next = inTray || !Array.from(children.values()).some(visible);
      if (owner.backgroundThrottling !== next) owner.backgroundThrottling = next;
    }
  }
  function watchVisibility(win, key) {
    const sync = () => {
      if (owner.isDestroyed()) return;
      syncThrottling();
      owner.send("workspace:visibility", key, !inTray && visible(win));
    };
    for (const event of ["show", "hide", "restore", "minimize"]) win.on(event, sync);
  }
  watchVisibility(main, "main");

  owner.ipc.on("workspace:reserve", (event, key, x, y) => {
    if (!trusted(event) || typeof key !== "string" || !key || key.length > 256 ||
        key === "main" || children.has(key) || inTray) {
      event.returnValue = "";
      return;
    }
    const position = Number.isFinite(x) && Number.isFinite(y)
      ? { x: Math.round(x), y: Math.round(y) } : {};
    pending = { key, name: randomUUID(), position, expires: Date.now() + 5000 };
    event.returnValue = pending.name;
  });
  owner.ipc.on("workspace:release", (event, key) => {
    if (!trusted(event)) return;
    if (pending?.key === key) pending = undefined;
    const child = children.get(key);
    children.delete(key);
    if (child) {
      frames.park(child);
      child.destroy();
      syncThrottling();
    }
  });
  owner.ipc.on("workspace:focus", (event, key) => {
    if (!trusted(event)) return;
    if (key === "main") return showMain();
    const child = children.get(key);
    if (!child || inTray || hidden) return;
    if (child.isMinimized()) child.restore();
    child.show();
    child.focus();
  });

  owner.setWindowOpenHandler(details => {
    const frame = frames.handleOpen(details);
    if (frame) return frame;
    const { frameName, url, features, postBody } = details;
    if (!pending || frameName !== pending.name) return { action: "deny" };
    const { key, position, expires } = pending;
    pending = undefined;
    if (expires < Date.now() || url !== "about:blank" || features || postBody) return { action: "deny" };
    owner.once("did-create-window", child => {
      children.set(key, child);
      child.setMenu(null);
      bindEditMenu?.(child);
      child.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      child.webContents.on("will-navigate", event => event.preventDefault());
      child.webContents.on("will-attach-webview", event => event.preventDefault());
      child.on("close", event => {
        if (owner.isDestroyed()) return;
        event.preventDefault();
        owner.send("workspace:close", key);
      });
      child.on("closed", () => {
        if (children.get(key) !== child || owner.isDestroyed()) return;
        children.delete(key);
        syncThrottling();
        owner.send("workspace:close", key);
      });
      watchVisibility(child, key);
      if (!hidden && !inTray) child.showInactive();
    });
    return {
      action: "allow",
      overrideBrowserWindowOptions: {
        ...titleBar, ...position, width: 960, height: 740, minWidth: 420, minHeight: 320, icon,
        show: false, autoHideMenuBar: true, title: main.getTitle(),
        webPreferences: { contextIsolation: true, nodeIntegration: false, webviewTag: false, sandbox: true },
      },
    };
  });

  function clear() {
    frames.clear();
    pending = undefined;
    const windows = [...children.values()];
    children.clear();
    syncThrottling();
    for (const child of windows) if (!child.isDestroyed()) child.destroy();
  }
  owner.on("render-process-gone", clear);
  owner.on("destroyed", clear);
  // A reload replaces the owning React tree. A cancelled beforeunload does not commit.
  owner.on("did-navigate", clear);
  return {
    applyTitleBarTheme,
    hasChildren: () => children.size > 0,
    hide() {
      inTray = true;
      pending = undefined;
      for (const child of children.values()) child.hide();
    },
    restore() {
      if (!inTray) return;
      inTray = false;
      if (!hidden) for (const child of children.values()) child.showInactive();
    },
  };
}

module.exports = { bindWorkspaceWindows, titleBarOptions };
