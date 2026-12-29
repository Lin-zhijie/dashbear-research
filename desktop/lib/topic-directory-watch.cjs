const { watch } = require("node:fs");
const { resolveWorkspacePath } = require("./run-documents.cjs");

function registerTopicDirectoryWatch(ipcMain, getWindow, topicRoot, openWatch = watch) {
  const clients = new WeakMap();
  function trusted(event) {
    const win = getWindow();
    return win && !win.isDestroyed() && event.sender === win.webContents &&
      !event.sender.isDestroyed() && event.senderFrame === event.sender.mainFrame;
  }

  ipcMain.on("manager:unwatch-topic-directory", (event, id) => {
    if (trusted(event)) clients.get(event.sender)?.stop(id);
  });
  ipcMain.on("manager:watch-topic-directory", (event, id, request) => {
    if (!trusted(event) || !Number.isSafeInteger(id)) return;
    const sender = event.sender;
    if (!clients.has(sender)) clients.set(sender, createClient(sender, topicRoot, openWatch));
    clients.get(sender).start(id, request);
  });
}

function createClient(sender, topicRoot, openWatch) {
  const subscriptions = new Map();
  const directories = new Map();

  function stop(id) {
    const subscription = subscriptions.get(id);
    if (!subscription) return;
    subscriptions.delete(id);
    const entry = subscription.entry;
    if (!entry || !entry.ids.delete(id) || entry.ids.size) return;
    directories.delete(entry.path);
    clearTimeout(entry.timer);
    entry.watcher.close();
  }

  function clear() {
    for (const id of subscriptions.keys()) stop(id);
  }
  sender.on("did-navigate", clear);
  sender.on("render-process-gone", clear);
  sender.once("destroyed", clear);

  function notify(id, failed = false) {
    if (failed) stop(id);
    try { sender.send("manager:topic-directory", id, failed); }
    catch { stop(id); }
  }

  function observe(path) {
    const entry = { path, ids: new Set() };
    entry.watcher = openWatch(path, { recursive: false, persistent: false }, (event, name) => {
      if (!entry.ids.size || entry.timer || (event !== "rename" && name)) return;
      // 合并一次重命名的旧名和新名，以及短时间内批量创建的条目。
      entry.timer = setTimeout(() => {
        entry.timer = null;
        for (const id of entry.ids) notify(id);
      }, 60);
    });
    const fail = () => {
      for (const id of entry.ids) notify(id, true);
    };
    entry.watcher.on("error", fail);
    entry.watcher.on("close", fail);
    directories.set(path, entry);
    return entry;
  }

  async function start(id, request) {
    if (subscriptions.has(id)) return;
    if (subscriptions.size >= 256) return notify(id, true);
    // 在首次 await 前登记，目录解析期间也可取消，重载后同号请求互不干扰。
    const subscription = {};
    subscriptions.set(id, subscription);
    try {
      const root = await topicRoot(request.topicId);
      if (subscriptions.get(id) !== subscription) return;
      const directory = await resolveWorkspacePath(root, request.relativePath);
      if (subscriptions.get(id) !== subscription) return;
      if (!directory.isDirectory) return notify(id, true);
      const path = directory.absolutePath;
      subscription.entry = directories.get(path) ?? observe(path);
      subscription.entry.ids.add(id);
      notify(id); // 覆盖首次列目录到监听建立之间的变化。
    } catch {
      if (subscriptions.get(id) === subscription) notify(id, true);
    }
  }
  return { start, stop };
}

module.exports = { registerTopicDirectoryWatch };
