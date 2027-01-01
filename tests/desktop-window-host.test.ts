import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { expect, it, vi } from "vitest";
import { mayDetach } from "../desktop/renderer-src/windows/guestGuard.js";

const { bindWorkspaceWindows, titleBarOptions } = createRequire(import.meta.url)("../desktop/lib/workspace-windows.cjs");

function createHost() {
  let visible = false;
  const webContents = Object.assign(new EventEmitter(), {
    ipc: new EventEmitter(), mainFrame: {}, send: vi.fn(), setWindowOpenHandler: vi.fn(),
    backgroundThrottling: true, isDestroyed: () => false,
  });
  const host = Object.assign(new EventEmitter(), {
    webContents, isVisible: () => visible, isMinimized: () => false,
    getTitle: () => "DashBear", setMenu: vi.fn(), setTitleBarOverlay: vi.fn(), isDestroyed: () => false,
    showInactive: vi.fn(() => { visible = true; host.emit("show"); }),
    hide: vi.fn(() => { visible = false; host.emit("hide"); }),
    destroy: vi.fn(() => { host.emit("closed"); }), focus: vi.fn(),
  });
  return host;
}

it("主窗和独立窗使用同一标题栏，新窗口继承当前主题，关闭后停止同步", () => {
  const main = createHost(), child = createHost();
  const group = bindWorkspaceWindows(main, { showMain: vi.fn() });
  const dark = { color: "#16161a", symbolColor: "#ededf1" };
  if (process.platform !== "win32") {
    expect(titleBarOptions()).toEqual({});
    expect(group.applyTitleBarTheme(dark).applied).toBe(false);
    return;
  }
  const sender = main.webContents;
  const event = { sender, senderFrame: sender.mainFrame, returnValue: "" };
  const open = sender.setWindowOpenHandler.mock.calls[0]![0];
  const reserve = (key: string) => {
    sender.ipc.emit("workspace:reserve", event, key);
    return open({ frameName: event.returnValue, url: "about:blank" }).overrideBrowserWindowOptions;
  };
  expect(reserve("topic")).toMatchObject({ ...titleBarOptions(), titleBarStyle: "hidden" });
  sender.emit("did-create-window", child);
  expect(group.applyTitleBarTheme(dark)).toEqual({ applied: true });
  for (const win of [main, child]) expect(win.setTitleBarOverlay).toHaveBeenCalledWith({ ...dark, height: 44 });
  expect(group.applyTitleBarTheme({ ...dark, color: "invalid" }).applied).toBe(false);
  sender.ipc.emit("workspace:release", event, "topic");
  expect(reserve("pane")).toMatchObject({ titleBarStyle: "hidden", titleBarOverlay: { ...dark, height: 44 } });
  const pane = createHost();
  sender.emit("did-create-window", pane);
  group.applyTitleBarTheme({ color: "#f5f5f5", symbolColor: "#242426" });
  expect(pane.setTitleBarOverlay).toHaveBeenCalledWith(titleBarOptions().titleBarOverlay);
  expect(child.setTitleBarOverlay).toHaveBeenCalledOnce();
});

it("rejects child-frame IPC and restores detached editors without stealing focus", () => {
  const main = createHost(), child = createHost();
  const sender = main.webContents;
  const event = { sender, senderFrame: sender.mainFrame, returnValue: "" };
  const foreign = { ...event, senderFrame: {} };
  const showMain = vi.fn();
  const group = bindWorkspaceWindows(main, { showMain });
  const open = sender.setWindowOpenHandler.mock.calls[0]![0];
  sender.ipc.emit("workspace:reserve", foreign, "editor");
  expect(foreign.returnValue).toBe("");
  sender.ipc.emit("workspace:reserve", event, "editor", -960, 110);
  const request = { frameName: event.returnValue, url: "about:blank" };
  expect(open(request).overrideBrowserWindowOptions).toMatchObject({ x: -960, y: 110, show: false });
  sender.emit("did-create-window", child);
  expect(open(request).action).toBe("deny");
  expect(sender.backgroundThrottling).toBe(false);
  group.hide();
  expect(child.isVisible()).toBe(false);
  expect(sender.backgroundThrottling).toBe(true);
  expect(sender.send).toHaveBeenCalledWith("workspace:visibility", "editor", false);
  group.restore();
  expect(child.isVisible()).toBe(true);
  expect(child.focus).not.toHaveBeenCalled();
  sender.ipc.emit("workspace:focus", event, "main");
  expect(showMain).toHaveBeenCalledOnce();
  sender.ipc.emit("workspace:release", foreign, "editor");
  expect(child.destroy).not.toHaveBeenCalled();
  sender.ipc.emit("workspace:release", event, "editor");
  expect(child.destroy).toHaveBeenCalledOnce();
  expect(sender.backgroundThrottling).toBe(true);
});

it("keeps nested webviews and HTML holders in their original document", () => {
  const alert = vi.fn();
  vi.stubGlobal("window", { alert });
  try {
    for (const guest of [".db-html-holder", ".db-web-pane", "login"]) {
      const element = { matches: (selector: string) => selector === guest, closest: (selector: string) => selector === guest };
      const root = { querySelector: () => element } as unknown as HTMLElement;
      expect(mayDetach(root)).toBe(false);
    }
    expect(alert).toHaveBeenCalledTimes(3);
    expect(mayDetach({ querySelector: () => null } as unknown as HTMLElement)).toBe(true);
  } finally {
    vi.unstubAllGlobals();
  }
});
