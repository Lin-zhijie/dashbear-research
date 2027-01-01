import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { expect, it, vi } from "vitest";

const { bindWindowFrames } = createRequire(import.meta.url)("../desktop/lib/window-frames.cjs");

function fixture() {
  const host = (scale: number) => ({
    contentView: { addChildView: vi.fn(), removeChildView: vi.fn() },
    webContents: { ipc: new EventEmitter(), mainFrame: {}, getZoomFactor: () => scale },
    isDestroyed: () => false,
  });
  const main = host(1), child = host(1.25);
  const wc = Object.assign(new EventEmitter(), {
    getZoomFactor: () => 1, setZoomFactor: vi.fn(), setWindowOpenHandler: vi.fn(),
    close: vi.fn(), isDestroyed: () => false,
  });
  class WebContentsView {
    webContents = wc;
    setBounds = vi.fn();
    setVisible = vi.fn();
  }
  const frames = bindWindowFrames(main, new Map([["child", child]]), { WebContentsView });
  const sender = main.webContents;
  const event = { sender, senderFrame: sender.mainFrame, returnValue: "" };
  const reserve = (e = event) => {
    sender.ipc.emit("workspace-frame:reserve", e);
    return e.returnValue;
  };
  const open = (frameName: string, url = "about:blank") => frames.handleOpen({ frameName, url });
  return { frames, main, child, wc, reserve, open, event, ipc: sender.ipc };
}

it("only the workbench main frame can reserve one blank plugin parent per token", () => {
  const { open, reserve, event, frames } = fixture();
  expect(reserve({ ...event, senderFrame: {} })).toBe("");
  const id = reserve();
  expect(open(id, "https://example.org")).toEqual({ action: "deny" });
  expect(open(id)).toBeUndefined();
  const next = reserve();
  expect(open(next).overrideBrowserWindowOptions.webPreferences).toEqual({
    sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false,
  });
  expect(open(next)).toBeUndefined();
  const stale = reserve();
  frames.clear();
  expect(open(stale)).toBeUndefined();
});

it("moves the original view, parks it before close, and releases it once", () => {
  const { main, child, wc, reserve, open, frames, ipc, event } = fixture();
  const id = reserve();
  expect(open(id).createWindow({})).toBe(wc);
  const view = main.contentView.addChildView.mock.calls[0]![0];
  expect(wc.setWindowOpenHandler.mock.calls[0]![0]({})).toEqual({ action: "deny" });
  const bounds = { x: 8, y: 20, width: 400, height: 200 };
  ipc.emit("workspace-frame:place", { ...event, senderFrame: {} }, id, "child", bounds);
  ipc.emit("workspace-frame:place", event, id, "child", { ...bounds, x: NaN });
  expect(child.contentView.addChildView).not.toHaveBeenCalled();
  ipc.emit("workspace-frame:place", event, id, "child", bounds);
  expect(child.contentView.addChildView).toHaveBeenCalledWith(view);
  expect(view.setBounds).toHaveBeenCalledWith({ x: 10, y: 25, width: 500, height: 250 });
  expect(wc.setZoomFactor).toHaveBeenCalledWith(1.25);
  frames.park(child);
  expect(main.contentView.addChildView).toHaveBeenNthCalledWith(2, view);
  expect(view.setVisible).toHaveBeenLastCalledWith(false);
  ipc.emit("workspace-frame:release", { ...event, senderFrame: {} }, id);
  expect(wc.close).not.toHaveBeenCalled();
  ipc.emit("workspace-frame:release", event, id);
  frames.clear();
  expect(wc.close).toHaveBeenCalledTimes(1);
});
