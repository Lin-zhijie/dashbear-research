const path = require("node:path");
const { createSpeech } = require("./service.cjs");

// Permissions on separate browser guest sessions stay denied. A plugin iframe
// shares the window but is never the top frame, even during a recording.
function microphonePermissions(session, getWindow) {
  let armedUntil = 0;
  const allowed = (wc, details) => {
    const win = getWindow();
    return !!win && !win.isDestroyed() && win.isVisible() && wc === win.webContents &&
      details.isMainFrame === true && details.requestingUrl === wc.getURL() && Date.now() < armedUntil;
  };
  const existing = (wc, permission, details) => {
    if (permission === "clipboard-read") return wc === getWindow()?.webContents && details.isMainFrame === true;
    return ["clipboard-sanitized-write", "notifications", "fullscreen", "pointerLock"].includes(permission);
  };
  session.setPermissionCheckHandler((wc, permission, _origin, details) => {
    if (permission === "media") return details.mediaType === "audio" && allowed(wc, details);
    return existing(wc, permission, details);
  });
  session.setPermissionRequestHandler((wc, permission, reply, details) => {
    if (permission !== "media") return reply(existing(wc, permission, details));
    const grant = details.mediaTypes?.length === 1 && details.mediaTypes[0] === "audio" && allowed(wc, details);
    if (grant) armedUntil = 0;
    reply(grant);
  });
  return enabled => { armedUntil = enabled ? Date.now() + 15000 : 0; };
}

function registerSpeech({ ipcMain, app, powerMonitor, net, dialog, session }, getWindow, dir, polish) {
  const permit = microphonePermissions(session.defaultSession, getWindow);
  const emit = (channel, state) => {
    const wc = getWindow()?.webContents;
    if (wc && !wc.isDestroyed()) wc.send(channel, state);
  };
  const service = createSpeech({
    root: path.join(dir, "speech"), fetch: (url, options) => net.fetch(url, options),
    emit: state => emit("speech:changed", state), polish,
  });
  const interrupt = () => {
    permit(false);
    service.cancel();
    emit("speech:suspend");
  };
  powerMonitor.on("suspend", interrupt);
  powerMonitor.on("lock-screen", interrupt);
  app.on("browser-window-created", (_event, win) => {
    win.on("hide", () => { if (win === getWindow()) interrupt(); });
    win.webContents.on("render-process-gone", () => { if (win === getWindow()) interrupt(); });
    win.webContents.on("did-start-navigation", event => {
      if (win === getWindow() && event.isMainFrame && !event.isSameDocument) interrupt();
    });
  });
  app.once("will-quit", () => service.close());

  const operations = {
    state: service.current,
    configure: async prefs => {
      const result = await service.configure(prefs);
      if (!result.settings.enabled) interrupt();
      return result;
    },
    install: () => service.install(),
    "cancel-install": service.cancelInstall,
    import: async () => {
      const win = getWindow();
      const selected = await dialog.showOpenDialog(win, { title: "选择包含模型和两个运行库压缩包的目录", properties: ["openDirectory"] });
      if (win !== getWindow() || selected.canceled || !selected.filePaths[0]) return service.current();
      return service.install(selected.filePaths[0]);
    },
    uninstall: service.uninstall,
    arm: async () => {
      await service.arm();
      permit(true);
    },
    disarm: () => { permit(false); return service.disarm(); },
    transcribe: input => { permit(false); return service.transcribe(input); },
    cancel: id => service.cancel(id),
  };
  for (const [op, handler] of Object.entries(operations)) {
    ipcMain.handle("speech:" + op, (event, value) => {
      if (!getWindow() || event.sender !== getWindow().webContents || event.senderFrame !== event.sender.mainFrame)
        throw Error("请从工作台使用语音输入。");
      return handler(value);
    });
  }
}

module.exports = { registerSpeech, microphonePermissions };
