import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createContext, runInContext } from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const { createBrowserLibrary } = require("../desktop/lib/browser-library.cjs");
const { sanitizeURL } = require("../desktop/lib/browser-url.cjs");
const origin = "https://books.example";
const url = origin + "/article";
const login = { kind: "password", origin, username: "reader", password: "p'\\\"\n);throw('secret')" };
let dir: string;

beforeEach(async () => { dir = await mkdtemp(path.join(os.tmpdir(), "dashbear-library-")); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

function fixture() {
  const vault = new Map<string, string>();
  const safeStorage = {
    isAsyncEncryptionAvailable: async () => true,
    getSelectedStorageBackend: () => "kwallet6",
    encryptStringAsync: vi.fn(async (input: string) => {
      const id = "mock-key-" + vault.size;
      vault.set(id, input);
      return Buffer.from(id);
    }),
    decryptStringAsync: vi.fn(async (cipher: Buffer) => ({ result: vault.get(cipher.toString())! })),
  };
  const open = () => createBrowserLibrary({ dir, safeStorage });
  return { safeStorage, open, lib: open() };
}

async function contents() {
  return Promise.all((await readdir(dir)).map((file) => readFile(path.join(dir, file), "utf8")));
}

describe("browser library", () => {
  it("keeps research references but removes URL credentials, signed links and authentication callbacks", () => {
    expect(sanitizeURL(url + "?doi=10.1000%2Fpaper&id=2&access_token=no&X-Amz-Signature=no#section-2"))
      .toBe(url + "?doi=10.1000%2Fpaper&id=2#section-2");
    expect(sanitizeURL(url + "?q=snow+line&state=no#access_token=no")).toBe(url + "?q=snow+line");
    expect(sanitizeURL(url + "?q=https%3A%2F%2Fexample.org%3Ftoken%3Dno")).toBe(url);
    expect(sanitizeURL(origin + "/oauth/callback?id=no&code=no#no")).toBe(origin + "/");
    for (const invalid of ["file:///secret", "https://u:pass@example.com", "data:text/html,hi", "javascript:1", null]) {
      expect(sanitizeURL(invalid)).toBe("");
    }
  });

  it("serializes parallel visits and edits, isolates topics and reopens sanitized records", async () => {
    const { lib, open } = fixture();
    const topic = "../topic";
    const link = url + "?id=2&token=redactme#access_token=redactme";
    const item = { url: link, title: "Title " + link };
    await Promise.all([
      lib.visit(topic, { url: "about:blank" }),
      lib.visit(topic, item),
      lib.visit(topic, { ...item, title: "Updated" }),
      lib.visit(topic, { url: origin }),
      lib.change(topic, { ...item, kind: "bookmark" }),
      lib.change(topic, { ...item, kind: "excerpt", text: "引用 " + link }),
    ]);
    const snapshot = await open().snapshot(topic);
    expect(snapshot.history.map((item: { title: string }) => item.title)).toEqual([origin + "/", "Updated"]);
    expect(snapshot.excerpts[0].text).toBe("引用 " + url + "?id=2");
    expect((await contents()).join("")).not.toContain("redactme");
    expect((await lib.snapshot("topic")).bookmarks).toEqual([]);
    const { id, createdAt } = snapshot.bookmarks[0];
    await lib.change(topic, { kind: "bookmark", url, title: "修订", id });
    expect((await lib.snapshot(topic)).bookmarks).toEqual([{ id, createdAt, url, title: "修订" }]);
    for (const collection of ["bookmarks", "history", "excerpts"]) {
      await lib.change(topic, { kind: "remove", collection, id: snapshot[collection][0].id });
    }
    expect((await lib.snapshot(topic)).history).toHaveLength(1);
    await lib.change(topic, { kind: "clearHistory" });
    expect(await open().snapshot(topic)).toMatchObject({ bookmarks: [], history: [], excerpts: [] });
    expect((await readdir(dir)).every((file) => file.endsWith(".json"))).toBe(true);
  });

  it("evicts the oldest visits and preserves corrupt files on write failure", async () => {
    const { lib } = fixture();
    await lib.visit("A", { url });
    const file = path.join(dir, (await readdir(dir))[0]!);
    const history = Array.from({ length: 500 }, (_, i) => ({ id: String(i), title: "", createdAt: 999 - i, url: url + i }));
    await writeFile(file, JSON.stringify(history));
    await lib.visit("A", { url });
    const { history: result } = await lib.snapshot("A");
    expect(result).toHaveLength(500);
    expect(result.at(-1).id).toBe("498");
    await writeFile(file, "{broken");
    await expect(lib.visit("A", { url })).rejects.toThrow();
    expect(await readFile(file, "utf8")).toBe("{broken");
    await expect(lib.change("A", { kind: "remove", collection: "../other", id: "0" })).rejects.toThrow();
  });
});

// Exercise the exact scripts in a separate JS realm. Reading the password or submitting would fail the test.
function guestFixture() {
  const form = { method: "post", action: origin + "/login", submit: vi.fn() };
  const writes: string[] = [];
  function input(type: string, left: number) {
    return {
      type, form, autocomplete: "", visible: true,
      get value(): string { throw new Error("Unexpected form read"); },
      set value(value: string) { writes.push(value); },
      dispatchEvent: vi.fn(), matches: () => false, closest: () => null,
      checkVisibility() { return this.visible; },
      getBoundingClientRect: () => ({ left, top: 16, width: 60, height: 20 }),
    };
  }
  const user = input("email", 0);
  const password = input("password", 100);
  const fields = [user, password];
  const document = {
    visibilityState: "visible", baseURI: url,
    elementFromPoint: (x: number) => x > 100 ? password : user,
    querySelectorAll: () => fields, querySelector: () => null,
  };
  const location = new URL(url);
  const window: Record<string, unknown> = { origin, isSecureContext: true };
  window.top = window;
  const context = createContext({ document, window, location, Event, URL });
  const guest = {
    isDestroyed: () => false, isLoadingMainFrame: () => false,
    getURL: () => url, mainFrame: { origin, detached: false },
    executeJavaScriptInIsolatedWorld: vi.fn(async (id: number, [{ code }]: [{ code: string }], gesture: boolean) => {
      expect([0, 999]).not.toContain(id);
      expect(gesture).toBe(false);
      return runInContext(code, context);
    }),
  };
  return { guest, form, user, password, window, document, location, writes };
}

describe("browser credentials", () => {
  it("only decrypts for explicit fill and exposes metadata only, including after updates and restart", async () => {
    const { lib, safeStorage, open } = fixture();
    await lib.change("A", { ...login, password: "secret-before" });
    const { id, createdAt } = (await open().snapshot("A")).passwords[0];
    await lib.change("A", { ...login, id });
    expect((await contents()).join("")).not.toContain("secret");
    const { passwords } = await open().snapshot("A");
    expect(passwords).toEqual([{ id, createdAt, origin, username: login.username }]);
    expect(safeStorage.decryptStringAsync).not.toHaveBeenCalled();
    const { guest, form, writes } = guestFixture();
    await expect(lib.change("B", { kind: "fill", id }, guest)).rejects.toThrow();
    await expect(lib.change("A", { kind: "fill", id }, guest)).resolves.toBeUndefined();
    expect(writes).toEqual([login.username, login.password]);
    expect(form.submit).not.toHaveBeenCalled();
    await lib.change("A", { kind: "remove", collection: "passwords", id });
    expect((await open().snapshot("A")).passwords).toEqual([]);
  });

  it("fails closed on plaintext storage, unknown keyrings and non-HTTPS sites", async () => {
    const { lib, safeStorage } = fixture();
    await expect(lib.change("A", { ...login, origin: "http://books.example" })).rejects.toThrow();
    for (const backend of ["basic_text", "unknown", "unsupported"]) {
      safeStorage.getSelectedStorageBackend = () => backend;
      expect((await lib.snapshot("A")).passwordsAvailable).toBe(false);
      await expect(lib.change("A", login)).rejects.toThrow();
    }
    expect(safeStorage.encryptStringAsync).not.toHaveBeenCalled();
    safeStorage.getSelectedStorageBackend = () => "gnome_libsecret";
    safeStorage.encryptStringAsync.mockImplementationOnce(async (s) => Buffer.from(s));
    await expect(lib.change("A", login)).rejects.toThrow();
    expect(await readdir(dir)).toEqual([]);
  });

  it("refuses subdomains, alternate ports, subframes, hidden inputs, GET and cross-site forms before decryption", async () => {
    const { lib, safeStorage } = fixture();
    await lib.change("A", login);
    const { id } = (await lib.snapshot("A")).passwords[0];
    const attempts: Array<(page: ReturnType<typeof guestFixture>) => void> = [
      ({ guest }) => { guest.getURL = () => origin + ":9001"; },
      ({ guest }) => { guest.getURL = () => "https://sub.books.example/"; },
      ({ guest }) => { guest.mainFrame.origin = "null"; },
      ({ window }) => { window.top = {}; },
      ({ document }) => { document.visibilityState = "hidden"; },
      ({ password }) => { password.visible = false; },
      ({ password }) => { password.autocomplete = "new-password"; },
      ({ form }) => { form.action = "https://evil.example/"; },
      ({ form }) => { form.method = "get"; },
    ];
    for (const alter of attempts) {
      const page = guestFixture();
      alter(page);
      await expect(lib.change("A", { kind: "fill", id }, page.guest)).rejects.toThrow();
      expect(page.writes).toEqual([]);
    }
    expect(safeStorage.decryptStringAsync).not.toHaveBeenCalled();
  });

  it("detects changes during decryption and never relays script errors or retargets ciphertext", async () => {
    const { lib, safeStorage } = fixture();
    await lib.change("A", login);
    const { id } = (await lib.snapshot("A")).passwords[0];
    const decrypt = safeStorage.decryptStringAsync.getMockImplementation()!;
    for (const mode of ["frame", "location", "form", "error"]) {
      const page = guestFixture();
      safeStorage.decryptStringAsync.mockImplementationOnce(async (buf) => {
        if (mode === "frame") page.guest.mainFrame = { ...page.guest.mainFrame };
        if (mode === "location") page.location.href = origin + "/different";
        if (mode === "form") page.password.type = "text";
        if (mode === "error") page.guest.executeJavaScriptInIsolatedWorld.mockRejectedValueOnce(new Error(login.password));
        return decrypt(buf);
      });
      await expect(lib.change("A", { kind: "fill", id }, page.guest)).rejects.toThrow(/^无法安全填充。[^']+$/);
      expect(page.writes).toEqual([]);
    }
    const file = path.join(dir, (await readdir(dir))[0]!);
    const entries = JSON.parse(await readFile(file, "utf8"));
    entries[0].username = "attacker";
    await writeFile(file, JSON.stringify(entries));
    const page = guestFixture();
    await expect(lib.change("A", { kind: "fill", id }, page.guest)).rejects.toThrow();
    expect(page.writes).toEqual([]);
  });
});

// Opt-in smoke test for the installed Electron, using an isolated profile and a synthetic HTTPS response.
// DASHBEAR_BROWSER_SMOKE=1 npm test -- tests/browser-library.test.ts
it.runIf(process.env.DASHBEAR_BROWSER_SMOKE === "1")("fills only a matching synthetic HTTPS document in Electron", async () => {
  const script = path.join(dir, "fixture.cjs");
  await writeFile(script, `
const { app, BrowserWindow, safeStorage } = require("electron");
const { createBrowserLibrary } = require(process.env.LIB_PATH);
const assert = require("node:assert/strict");
const { once } = require("node:events");
const fs = require("node:fs/promises");

app.whenReady().then(async () => {
  const origin = "https://books.example";
  const dir = app.getPath("userData") + "/test-data";
  const library = createBrowserLibrary({ dir, safeStorage });
  assert((await library.snapshot("A")).passwordsAvailable, "System keyring unavailable");
  const account = { kind: "password", origin, username: "fictional-reader", password: "FAKE-password1234" };
  await library.change("A", account);
  const snapshot = await library.snapshot("A");
  const { id } = snapshot.passwords[0];
  assert(!JSON.stringify(snapshot).includes(account.password));
  const [file] = await fs.readdir(dir);
  assert(!(await fs.readFile(dir + "/" + file, "utf8")).includes(account.password));

  const win = new BrowserWindow({
    show: false,
    webPreferences: {
      sandbox: true, contextIsolation: true, nodeIntegration: false,
      backgroundThrottling: false, partition: "isolated-unit",
    },
  });
  const guest = win.webContents;
  const form = '<!doctype html><form method="post" action="/login"><input type="text"><input type="password"></form>' +
    '<script>window.submitted=false; document.forms[0].onsubmit=(e)=>{ e.preventDefault(); window.submitted=true; };</script>';
  guest.session.protocol.handle("https", () => new Response(form, { headers: { "content-type": "text/html" } }));
  async function navigate(url) {
    await Promise.all([once(guest, "did-stop-loading"), guest.loadURL(url)]);
  }
  await navigate(origin + "/login");
  await library.change("A", { kind: "fill", id }, guest);
  assert(await guest.executeJavaScript(
    'document.forms[0].elements[0].value==="fictional-reader" && ' +
    'document.forms[0].elements[1].value==="FAKE-password1234" && window.submitted===false'
  ));
  await navigate("https://other.example/");
  await assert.rejects(library.change("A", { kind: "fill", id }, guest));
  assert(await guest.executeJavaScript('document.forms[0].elements[1].value===""'));
  console.log("cross-origin blocked");
  win.destroy();
  app.exit(0);
}).catch((error) => {
  console.error(error.message);
  app.exit(1);
});
`);
  const run = spawnSync(require("electron"), [
    "--user-data-dir=" + path.join(dir, "profile"), "--disable-gpu", "--disable-background-networking", script,
  ], {
    encoding: "utf8", timeout: 15_000, windowsHide: true,
    env: { ...process.env, LIB_PATH: require.resolve("../desktop/lib/browser-library.cjs") },
  });
  expect(run.status, run.stdout + run.stderr).toBe(0);
  expect(run.stdout).toContain("cross-origin blocked");
}, 20_000);

