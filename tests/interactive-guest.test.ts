import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { expect, it, vi } from "vitest";

const { createBrowserGuests } = createRequire(import.meta.url)("../desktop/lib/browser-guest.cjs");

it("离线预览不使用浏览器历史、密码填充、下载或网络权限", () => {
  const ses = Object.assign(new EventEmitter(), {
    webRequest: { onBeforeRequest: vi.fn() }, enableNetworkEmulation: vi.fn(),
    setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn(),
    setDisplayMediaRequestHandler: vi.fn(), setDevicePermissionHandler: vi.fn(),
  });
  const owner = Object.assign(new EventEmitter(), { send: vi.fn(), isDestroyed: () => false });
  const onVisit = vi.fn();
  const guests = createBrowserGuests({
    getKernelUrl: () => "http://127.0.0.1:29181", onVisit,
    electron: { session: { fromPartition: () => ses } },
  });
  guests.bind({ webContents: owner });
  const topic = "top_demo";
  const reservation = guests.acquire(owner, topic, "preview");
  expect(reservation.partition).toBe("dashbear-offline-html");
  expect(ses.enableNetworkEmulation).toHaveBeenCalledWith({ offline: true });
  const prefs = { preload: "host.cjs", webviewTag: true };
  const src = "about:blank#" + reservation.lease;
  owner.emit("will-attach-webview", {}, prefs, { src, partition: reservation.partition });
  expect(prefs).toMatchObject({ sandbox: true, nodeIntegration: false, contextIsolation: true,
    preload: expect.stringMatching(/preview-frame\.cjs$/), webviewTag: false });
  const guest = Object.assign(new EventEmitter(), {
    session: ses, hostWebContents: owner, getURL: () => src, isDestroyed: () => false,
    close: vi.fn(), setWindowOpenHandler: vi.fn(), setWebRTCIPHandlingPolicy: vi.fn(),
  });
  owner.emit("did-attach-webview", {}, guest);
  guest.emit("dom-ready");
  expect(() => guests.resolve(owner, topic, reservation.lease)).toThrow();
  const intercept = ses.webRequest.onBeforeRequest.mock.calls[0]![0];
  for (const url of ["https://example.org", "http://localhost:5173", "file:///private",
    "dashbear-plugin://other/asset", "ws://localhost:8080", "dashbear-run-pdf://document"]) {
    const reply = vi.fn();
    intercept({ url, resourceType: "image" }, reply);
    expect(reply).toHaveBeenCalledWith({ cancel: true });
    const preventDefault = vi.fn();
    guest.emit("will-frame-navigate", { isMainFrame: false, url, preventDefault });
    expect(preventDefault).toHaveBeenCalledOnce();
  }
  const preventDefault = vi.fn();
  ses.emit("will-download", { preventDefault });
  expect(preventDefault).toHaveBeenCalledOnce();
  guest.emit("did-finish-load");
  expect(onVisit).not.toHaveBeenCalled();
  expect(guest.setWindowOpenHandler.mock.calls[0]![0]({ url: "https://example.org/" })).toEqual({ action: "deny" });
  expect(owner.send).not.toHaveBeenCalled();
  guests.release(owner, reservation.lease);
  expect(guest.close).toHaveBeenCalledOnce();
});
