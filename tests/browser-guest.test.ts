import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

const { createBrowserGuests } = createRequire(import.meta.url)("../desktop/lib/browser-guest.cjs");
const topic = "top_example";
type Reservation = { lease: string; partition: string };

function fixture(visited: string[] = []) {
  const ses = Object.assign(new EventEmitter(), {
    webRequest: { onBeforeRequest: vi.fn() },
    cookies: { get: vi.fn(async (): Promise<{ domain: string }[]> => []) },
    setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn(),
    setDisplayMediaRequestHandler: vi.fn(), setDevicePermissionHandler: vi.fn(),
    clearData: vi.fn(), clearAuthCache: vi.fn(),
  });
  const owner = Object.assign(new EventEmitter(), { send: vi.fn(), isDestroyed: () => false });
  const menu = vi.fn(() => ({ popup: vi.fn() }));
  const showSaveDialogSync = vi.fn((): string | undefined => undefined);
  const onVisit = vi.fn();
  const guests = createBrowserGuests({
    getKernelUrl: () => "http://127.0.0.1:29181",
    onVisit,
    getVisitedUrls: async () => visited,
    electron: { session: { fromPartition: () => ses }, Menu: { buildFromTemplate: menu }, dialog: { showSaveDialogSync } },
  });
  guests.bind({ webContents: owner });
  const reserve = (id = topic): Reservation => guests.acquire(owner, id);
  function request({ lease, partition }: Reservation) {
    const prefs = { preload: "host.cjs", webviewTag: true, additionalArguments: ["--bad"] };
    const preventDefault = vi.fn();
    owner.emit("will-attach-webview", { preventDefault }, prefs, { src: "about:blank#" + lease, partition });
    return { prefs, preventDefault };
  }
  function attach({ lease }: Reservation, session = ses) {
    const guest = Object.assign(new EventEmitter(), {
      session, hostWebContents: owner, ipc: new EventEmitter(), mainFrame: {},
      close: vi.fn(), isDestroyed: () => false, setWindowOpenHandler: vi.fn(),
      getURL: vi.fn(() => "about:blank#" + lease), getTitle: () => "Title",
    });
    owner.emit("did-attach-webview", {}, guest);
    guest.emit("dom-ready");
    guest.getURL.mockReturnValue("https://example.org/a?token=private");
    return guest;
  }
  const reservation = reserve();
  const open = () => { request(reservation); return attach(reservation); };
  return { ses, owner, guests, menu, onVisit, reserve, request, attach, reservation, open, showSaveDialogSync };
}

describe("topic browser guest ownership", () => {
  it("pins a sandbox and a known preload to one reservation, even when ready events arrive out of order", () => {
    const { owner, guests, reserve, request, attach, reservation: one } = fixture();
    const two = reserve();
    const other = reserve("top_other");
    expect(one.partition).toMatch(/^persist:/);
    expect(two.partition).toBe(one.partition);
    expect(other.partition).not.toBe(one.partition);
    expect(request({ ...one, partition: other.partition }).preventDefault).toHaveBeenCalled();
    const { prefs, preventDefault } = request(one);
    expect(preventDefault).not.toHaveBeenCalled();
    expect(prefs).toMatchObject({
      preload: expect.stringMatching(/browser-selection\.cjs$/), webviewTag: false, sandbox: true,
      contextIsolation: true, nodeIntegration: false, webSecurity: true, partition: one.partition,
    });
    expect(prefs).not.toHaveProperty("additionalArguments");
    expect(request(one).preventDefault).toHaveBeenCalled();
    request(two);
    const b = attach(two);
    const a = attach(one);
    expect(guests.resolve(owner, topic, one.lease)).toBe(a);
    expect(guests.resolve(owner, topic, two.lease)).toBe(b);
    expect(() => guests.resolve(owner, "top_other", one.lease)).toThrow();
    expect(() => guests.release({}, one.lease)).toThrow();
    expect(() => guests.acquire({}, topic)).toThrow();
    expect(attach(other).close).toHaveBeenCalled();
    guests.release(owner, one.lease);
    expect(a.close).toHaveBeenCalledOnce();
    expect(() => guests.resolve(owner, topic, one.lease)).toThrow();
    owner.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
    expect(b.close).toHaveBeenCalledOnce();
  });

  it("rejects a guest from another session or released before dom-ready", () => {
    const a = fixture();
    const b = fixture();
    a.request(a.reservation);
    expect(a.attach(a.reservation, b.ses).close).toHaveBeenCalledOnce();
    b.request(b.reservation);
    b.guests.release(b.owner, b.reservation.lease);
    expect(b.attach(b.reservation).close).toHaveBeenCalledOnce();
  });

  it("denies sensitive schemes, credentials, kernel aliases and downloads without blocking local development", () => {
    const { ses, reserve, open } = fixture();
    const guest = open();
    reserve();
    expect(ses.webRequest.onBeforeRequest).toHaveBeenCalledOnce();
    const before = ses.webRequest.onBeforeRequest.mock.calls[0]![0];
    function blocked(url: string, resourceType = "mainFrame") {
      const done = vi.fn();
      before({ url, resourceType }, done);
      return done.mock.calls[0]![0].cancel;
    }
    for (const url of ["file:///secret", "dashbear://topic/", "javascript:alert()", "https://user:abc@test.com/",
      "http://127.1:29181", "http://localhost.:29181", "ws://[::1]:29181/", "https://alias.test:29181"]) {
      expect(blocked(url, "xhr")).toBe(true);
      const preventDefault = vi.fn();
      guest.emit("will-redirect", { url, isMainFrame: true, preventDefault });
      expect(preventDefault).toHaveBeenCalled();
    }
    expect(blocked("data:text/html,hello")).toBe(true);
    expect(blocked("data:image/png,example", "image")).toBe(false);
    expect(blocked("http://localhost:5173")).toBe(false);
    expect(blocked("ws://localhost:5173", "webSocket")).toBe(false);
    expect(ses.setPermissionCheckHandler.mock.calls[0]![0]()).toBe(false);
    expect(ses.setDevicePermissionHandler.mock.calls[0]![0]()).toBe(false);
    const reply = vi.fn();
    ses.setPermissionRequestHandler.mock.calls[0]![0](guest, "clipboard-read", reply);
    expect(reply).toHaveBeenCalledWith(false);
    const preventDefault = vi.fn();
    ses.emit("will-download", { preventDefault });
    expect(preventDefault).toHaveBeenCalled();
  });

  it("requires a trusted gesture and a chosen save path, rejecting reentrant prompts and cancellations", () => {
    const item = {
      getInitiatorOrigin: () => "https://example.org", getURL: () => "https://example.org/file",
      getFilename: () => "..\\..\\results.pdf", getURLChain: () => ["https://example.org/file"],
      hasUserGesture: () => true, setSavePath: vi.fn(),
    };
    const { open, ses, showSaveDialogSync } = fixture();
    const guest = open();
    const event = { preventDefault: vi.fn() };
    ses.emit("will-download", event, { ...item, hasUserGesture: () => false }, guest);
    ses.emit("will-download", event, { ...item, getURLChain: () => ["file:///secret"] }, guest);
    expect(event.preventDefault).toHaveBeenCalledTimes(2);
    expect(showSaveDialogSync).not.toHaveBeenCalled();
    showSaveDialogSync.mockImplementation(() => {
      ses.emit("will-download", event, item, guest);
      return undefined;
    });
    ses.emit("will-download", event, item, guest);
    expect(event.preventDefault).toHaveBeenCalledTimes(4);
    expect(showSaveDialogSync).toHaveBeenCalledOnce();
    expect(showSaveDialogSync).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ defaultPath: "results.pdf" }));
    expect(item.setSavePath).not.toHaveBeenCalled();

    const confirmed = fixture();
    confirmed.showSaveDialogSync.mockReturnValue("D:\\Downloads\\chosen.bin");
    const accepted = { preventDefault: vi.fn() };
    confirmed.ses.emit("will-download", accepted, { ...item, getFilename: () => "photo\u202epdf.exe" }, confirmed.open());
    expect(confirmed.showSaveDialogSync).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ defaultPath: "photo_pdf.exe.download" }));
    expect(accepted.preventDefault).not.toHaveBeenCalled();
    expect(item.setSavePath).toHaveBeenCalledWith("D:\\Downloads\\chosen.bin");
  });

  it("forwards safe new tabs, keyboard shortcuts and only main-frame reference text to the owner", () => {
    const { owner, open, reservation, onVisit, menu } = fixture();
    const guest = open();
    const handler = guest.setWindowOpenHandler.mock.calls[0]![0];
    expect(handler({ url: "file:///tmp/secret" })).toEqual({ action: "deny" });
    handler({ url: "https://example.org", postBody: {} });
    expect(owner.send).not.toHaveBeenCalled();
    expect(handler({ url: "https://example.org" })).toEqual({ action: "deny" });
    expect(handler({ url: "https://example.org/duplicate" })).toEqual({ action: "deny" });
    expect(owner.send).toHaveBeenCalledWith("browser:event", { lease: reservation.lease, type: "open", url: "https://example.org" });
    guest.emit("did-finish-load");
    guest.emit("did-navigate-in-page", {}, "", false);
    expect(onVisit).toHaveBeenCalledOnce();
    const preventDefault = vi.fn();
    guest.emit("before-input-event", { preventDefault }, { type: "keyDown", control: true, key: "W" });
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(owner.send).toHaveBeenLastCalledWith("browser:event", { lease: reservation.lease, type: "close" });
    guest.ipc.emit("browser:selection", { senderFrame: {} }, "ignored");
    expect(owner.send).toHaveBeenCalledTimes(2);
    guest.ipc.emit("browser:selection", { senderFrame: guest.mainFrame }, "excerpt");
    expect(owner.send).toHaveBeenLastCalledWith("browser:event", {
      lease: reservation.lease, type: "selection", text: "excerpt", title: "Title", url: "https://example.org/a",
    });
    const params = { formControlType: "input-password", editFlags: {}, get selectionText() { throw Error("unexpected read"); } };
    guest.emit("context-menu", { preventDefault }, params);
    expect(menu).toHaveBeenCalledOnce();
  });

  it("retains origin ports from history and live tabs without reporting unrelated visits as logins", async () => {
    const { guests, owner, open, ses } = fixture(["http://localhost:5173/a", "https://unrelated.test/", "https://app.example.org:8443/a"]);
    open().getURL.mockReturnValue("http://localhost:4000/b");
    ses.cookies.get.mockResolvedValue([{ domain: "localhost" }, { domain: ".example.org" }]);
    expect(await guests.sites(owner, topic)).toEqual([
      { origin: "http://localhost:4000", cookies: 1 }, { origin: "http://localhost:5173", cookies: 1 },
      { origin: "https://app.example.org:8443", cookies: 1 },
    ]);
    await guests.clear(owner, topic, "http://localhost:5173");
    expect(ses.clearData).toHaveBeenCalledWith(expect.objectContaining({ origins: ["http://localhost:5173"] }));
  });

  it("returns only cookie counts and rejects malformed single-site clears without falling back to a full clear", async () => {
    const { guests, owner, ses } = fixture();
    ses.cookies.get.mockResolvedValue([{ domain: ".example.org" }, { domain: "example.org" }]);
    expect(await guests.sites(owner, topic)).toEqual([{ origin: "https://example.org", cookies: 2 }]);
    await expect(guests.clear(owner, topic, "")).rejects.toThrow();
    await expect(guests.clear(owner, topic, "https://example.org/page")).rejects.toThrow();
    expect(ses.clearData).not.toHaveBeenCalled();
    await guests.clear(owner, topic, "https://example.org");
    expect(ses.clearData).toHaveBeenCalledWith({ origins: ["https://example.org"], originMatchingMode: "origin-in-all-contexts" });
    expect(ses.clearAuthCache).not.toHaveBeenCalled();
    await guests.clear(owner, topic);
    expect(ses.clearAuthCache).toHaveBeenCalledOnce();
  });
});

it("the isolated preload never reads input selections or values and only relays trusted mouse selections", () => {
  const events = new EventEmitter();
  const send = vi.fn();
  const toString = vi.fn(() => "  page text ");
  const getSelection = vi.fn(() => ({ toString, rangeCount: 1, getRangeAt: () => ({ commonAncestorContainer: {} }) }));
  const script = readFileSync(new URL("../desktop/lib/browser-selection.cjs", import.meta.url), "utf8");
  runInNewContext(script, {
    process: { isMainFrame: true }, require: () => ({ ipcRenderer: { send } }),
    window: { addEventListener: events.on.bind(events), getSelection }, document: {},
  });
  const field = { nodeType: 1, closest: () => true, get value() { throw Error("unexpected read"); } };
  const mouse = { isTrusted: true, button: 0, composedPath: () => [] };
  events.emit("mouseup", { ...mouse, isTrusted: false });
  events.emit("mouseup", { ...mouse, composedPath: () => [field] });
  expect(getSelection).not.toHaveBeenCalled();
  events.emit("input", { isTrusted: true, target: field });
  expect(send).toHaveBeenCalledWith("browser:dirty");
  events.emit("mouseup", mouse);
  expect(send).toHaveBeenLastCalledWith("browser:selection", "page text");
});
