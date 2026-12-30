const path = require("node:path");
const { createBrowserLibrary } = require("./browser-library.cjs");
const { createBrowserGuests } = require("./browser-guest.cjs");

// No browser methods on the chat, kernel or plugin bridges. Only the top-level
// workbench can reserve a guest or request an explicit library operation.
function registerBrowser({ electron, getWindow, getKernelUrl }) {
  const { app, ipcMain, safeStorage } = electron;
  const library = createBrowserLibrary({ dir: path.join(app.getPath("userData"), "browser"), safeStorage });
  const guests = createBrowserGuests({
    getKernelUrl,
    getVisitedUrls: async topicId => (await library.snapshot(topicId)).history.map(entry => entry.url),
    async onVisit(topicId, entry) {
      try { await library.visit(topicId, entry); }
      catch { console.warn("未能保存网页历史记录"); }
    },
  });
  function handle(name, action) {
    ipcMain.handle("browser:" + name, (event, key, ...args) => {
      const owner = getWindow()?.webContents;
      if (!owner || owner.isDestroyed() || event.sender !== owner || event.senderFrame !== owner.mainFrame)
        throw Error("请从工作台的网页标签操作");
      if (typeof key !== "string" || !/^[a-zA-Z0-9_-]{1,160}$/.test(key)) throw Error("无效的课题或网页标识");
      return action(owner, key, ...args);
    });
  }
  handle("acquire", (owner, topicId, mode) => guests.acquire(owner, topicId, mode));
  handle("release", (owner, lease) => guests.release(owner, lease));
  handle("library", (_, topicId) => library.snapshot(topicId));
  handle("change", async (owner, topicId, action, lease) => {
    const guest = action?.kind === "fill" ? guests.resolve(owner, topicId, lease) : undefined;
    await library.change(topicId, action, guest);
    return library.snapshot(topicId);
  });
  handle("sites", (owner, topicId) => guests.sites(owner, topicId));
  handle("clear", (owner, topicId, origin) => guests.clear(owner, topicId, origin));
  return guests;
}
module.exports = { registerBrowser };
