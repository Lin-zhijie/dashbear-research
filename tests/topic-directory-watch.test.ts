import { EventEmitter } from "node:events";
import { promises as fs, readFileSync, watch, type FSWatcher, type WatchListener } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";

const { registerTopicDirectoryWatch } = createRequire(import.meta.url)("../desktop/lib/topic-directory-watch.cjs");

async function fixture() {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "dashbear-watch-"));
  const root = path.join(base, "topic");
  await fs.mkdir(path.join(root, "深层 #1"), { recursive: true });
  const ipcMain = new EventEmitter();
  const sender = Object.assign(new EventEmitter(), {
    mainFrame: {}, isDestroyed: () => false,
    send: (channel: string, ...args: unknown[]) => ipcRenderer.emit(channel, {}, ...args),
  });
  const ipcRenderer = Object.assign(new EventEmitter(), {
    send(channel: string, ...args: unknown[]) {
      ipcMain.emit(channel, { sender, senderFrame: sender.mainFrame }, ...args);
    },
  });
  let subscribe!: (request: object, change: () => void, error: () => void) => () => void;
  const contextBridge = {
    exposeInMainWorld(_: string, api: { watchTopicDirectory: typeof subscribe }) {
      subscribe = api.watchTopicDirectory;
    },
  };
  runInNewContext(readFileSync("desktop/preload.cjs", "utf8"), { require: () => ({ contextBridge, ipcRenderer }) });
  const watchers: FSWatcher[] = [];
  const closed = vi.fn();
  const topicRoot = vi.fn(async () => root);
  registerTopicDirectoryWatch(ipcMain, () => ({ webContents: sender, isDestroyed: () => false }), topicRoot,
    (dir: string, options: object, callback: WatchListener<string>) => {
      const watcher = watch(dir, options, callback);
      watchers.push(watcher);
      return watcher.on("close", closed);
    });
  const error = vi.fn();
  const change = vi.fn();
  const start = (relativePath = ".") => subscribe({ topicId: "t", relativePath }, change, error);
  async function dispose() {
    sender.emit("destroyed");
    await fs.rm(base, { recursive: true, force: true });
  }
  return { ipcMain, sender, topicRoot, watchers, closed, root, error, change, start, dispose };
}

it("单层订阅只通知增删改名，同一目录共享监听，最后一次取消时释放", async () => {
  const { root, start, change, error, watchers, closed, dispose } = await fixture();
  try {
    const a = start(), b = start("./");
    await vi.waitFor(() => expect(change).toHaveBeenCalledTimes(2));
    expect(watchers).toHaveLength(1);
    a();
    a();
    const file = path.join(root, "新建.txt"), renamed = path.join(root, "改名.txt");
    await fs.writeFile(file, "a");
    await vi.waitFor(() => expect(change).toHaveBeenCalledTimes(3));
    await fs.appendFile(file, "b");
    await fs.writeFile(path.join(root, "深层 #1", "child"), "");
    await delay(150);
    expect(change).toHaveBeenCalledTimes(3);
    await fs.rename(file, renamed);
    await vi.waitFor(() => expect(change).toHaveBeenCalledTimes(4));
    await fs.unlink(renamed);
    await vi.waitFor(() => expect(change).toHaveBeenCalledTimes(5));
    b();
    await vi.waitFor(() => expect(closed).toHaveBeenCalledTimes(1));
    expect(error).not.toHaveBeenCalled();
  } finally { await dispose(); }
});

it("拒绝子帧、越界、外链和普通文件，取消快于解析时不启动监听", async () => {
  const { ipcMain, root, sender, topicRoot, start, watchers, error, dispose } = await fixture();
  try {
    ipcMain.emit("manager:watch-topic-directory", { sender, senderFrame: {} }, 9, { topicId: "t", relativePath: "." });
    expect(topicRoot).not.toHaveBeenCalled();
    start()();
    await fs.symlink(path.dirname(root), path.join(root, "outside"), "junction");
    await fs.writeFile(path.join(root, "file"), "");
    for (const name of ["..", "outside", "file", "missing", root]) start(name);
    await vi.waitFor(() => expect(error).toHaveBeenCalledTimes(5));
    expect(watchers).toHaveLength(0);
  } finally { await dispose(); }
});

it("监听报错、重载、渲染进程退出和窗口销毁均释放资源", async () => {
  const { start, watchers, sender, change, closed, error, dispose } = await fixture();
  try {
    start();
    await vi.waitFor(() => expect(change).toHaveBeenCalledTimes(1));
    watchers[0]!.emit("error", new Error("offline"));
    await vi.waitFor(() => expect(closed).toHaveBeenCalledTimes(1));
    expect(error).toHaveBeenCalledTimes(1);
    for (const [index, event] of ["did-navigate", "render-process-gone", "destroyed"].entries()) {
      start("深层 #1");
      await vi.waitFor(() => expect(change).toHaveBeenCalledTimes(index + 2));
      sender.emit(event);
      await vi.waitFor(() => expect(closed).toHaveBeenCalledTimes(index + 2));
    }
    expect(error).toHaveBeenCalledTimes(1);
  } finally { await dispose(); }
});
