import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const load = createRequire(import.meta.url);
const { createMcodeLogin, officialPage, registerMcodeLogin } = load("../desktop/lib/mcode-login.cjs");
const { mcodeEnvironment } = load("../desktop/lib/chat/mcode-home.cjs");
let base: string, dir: string, home: string;

beforeEach(() => {
  base = fs.mkdtempSync(join(tmpdir(), "dashbear-login-"));
  dir = join(base, "workbench");
  home = join(dir, "agents", "mcode-home");
  vi.stubEnv("MINIMAX_DATA_DIR", join(base, "daily"));
  vi.stubEnv("DASHBEAR_HOME", join(base, "work"));
  vi.stubEnv("DASHBEAR_DEV_PROFILE", undefined);
  vi.stubEnv("DASHBEAR_USER_DATA_DIR", undefined);
  vi.stubEnv("PATH", base);
  vi.stubEnv("USERPROFILE", base);
  vi.stubEnv("HOME", base);
  const file = join(base, process.platform === "win32" ? "mcode.exe" : "mcode");
  fs.writeFileSync(file, "", { mode: 0o700 });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  fs.rmSync(base, { recursive: true, force: true, maxRetries: 3 });
});
function saved(region = "cn", status = "authenticated") {
  const folder = join(home, "auth", "prod", region, "mcode-public");
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(
    join(folder, "auth-state.json"),
    JSON.stringify({ status, region, clientId: "mcode-public" }),
  );
  fs.writeFileSync(join(folder, "auth.json"), "{}");
}
function fixture() {
  const owner = Object.assign(new EventEmitter(), { send: vi.fn(), isDestroyed: () => false, mainFrame: {} });
  const child = Object.assign(new EventEmitter(), {
    exitCode: null as number | null,
    stderr: new PassThrough(),
    kill: vi.fn(),
    killed: false,
  });
  const start = vi.fn(() => child);
  const resolve = vi.fn(async () => ({
    file: "node",
    prefix: ["cli.js"],
    env: { ...mcodeEnvironment(dir), MCODE_OAUTH_TOKEN_ENDPOINT: "never", MINIMAX_API_KEY: "never" },
  }));
  const guests = { acquireLogin: vi.fn(() => ({ lease: "test", partition: "temporary" })), release: vi.fn() };
  const auth = createMcodeLogin({ dir, guests, start, resolve, timeout: 1000 });
  const id = randomUUID();
  const close = (code = 0) => {
    child.exitCode = code;
    child.emit("close", code);
  };
  return { owner, child, start, resolve, guests, auth, id, close };
}

it("设置发现与聊天共用的 CLI，读取状态不启动登录或创建登录目录", async () => {
  const { auth, start } = fixture();
  expect(await auth.status()).toMatchObject({
    selected: expect.stringContaining("mcode"),
    status: "signedOut",
  });
  expect(start).not.toHaveBeenCalled();
  expect(fs.existsSync(home)).toBe(false);
  saved("cn", "expired");
  expect((await auth.status()).status).toBe("expired");
});
it("分段接收设备码，在隔离页面完成登录，渲染端不接收授权 URL 或凭据", async () => {
  const { owner, child, start, guests, auth, id, close } = fixture();
  const result = auth.login(owner, id, "en");
  await Promise.resolve();
  expect(start).toHaveBeenCalledWith(
    "node",
    ["cli.js", "login", "--no-browser", "--region", "global"],
    expect.objectContaining({
      shell: false,
      windowsHide: true,
      cwd: home,
      env: { MINIMAX_DATA_DIR: home, MAVIS_DATA_DIR: home, MAVIS_REGION: "en", MCODE_DISABLE_TELEMETRY: "1" },
    }),
  );
  child.stderr.write("Open: https://account.minimax.io/device?private=hidden\r\nCode: AB");
  expect(guests.acquireLogin).not.toHaveBeenCalled();
  child.stderr.write("CD-1234\r\nWaiting for authorization…\n");
  expect(owner.send).toHaveBeenCalledWith("manager:mcode-challenge", {
    id,
    lease: "test",
    partition: "temporary",
    code: "ABCD-1234",
  });
  saved("en");
  close();
  expect(await result).toBe("signedIn");
  expect(guests.release).toHaveBeenCalledWith(owner, "test");
  expect(mcodeEnvironment(dir).MAVIS_REGION).toBe("en");
  expect(fs.existsSync(join(base, "daily"))).toBe(false);
});
it("已有登录可无页面返回，空凭据或不匹配地区不计为成功", async () => {
  for (const hasAccount of [false, true]) {
    const { auth, owner, id, close, guests } = fixture();
    if (hasAccount) saved();
    const result = auth.login(owner, id, "cn");
    await Promise.resolve();
    close();
    expect(await result).toBe(hasAccount ? "signedIn" : "failed");
    expect(guests.acquireLogin).not.toHaveBeenCalled();
  }
});
it("同时只允许一次授权，取消只作用于本次请求，迟到结果无效", async () => {
  const { auth, owner, id, child, close } = fixture();
  const result = auth.login(owner, id, "cn");
  await Promise.resolve();
  expect(() => auth.login(owner, randomUUID(), "cn")).toThrow();
  auth.cancel(owner, randomUUID());
  auth.cancel({}, id);
  expect(child.kill).not.toHaveBeenCalled();
  auth.cancel(owner, id);
  expect(await result).toBe("cancelled");
  expect(child.kill).toHaveBeenCalledOnce();
  close();
  expect(fs.existsSync(join(home, ".dashbear-region"))).toBe(false);
});
it("拒绝非官方页面，不回显 CLI 输出，窗口重载或超时释放子进程", async () => {
  for (const url of [
    "https://minimax.io.example.org/",
    "https://account.minimax.cn:81/",
    "http://minimax.io",
    "https://user@minimaxi.com/",
    "file:///tmp/auth",
  ])
    expect(officialPage(url)).toBe(false);
  vi.useFakeTimers();
  for (const cause of ["failed", "cancelled", "timeout"]) {
    const { auth, owner, id, child, guests } = fixture();
    const result = auth.login(owner, id, "cn");
    await Promise.resolve();
    if (cause === "failed") child.stderr.write("Open: https://not-minimax.cn/private\nCode: ABCD-0123\n");
    if (cause === "cancelled") owner.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
    if (cause === "timeout") vi.advanceTimersByTime(1100);
    expect(await result).toBe(cause);
    expect(guests.acquireLogin).not.toHaveBeenCalled();
    expect(child.kill).toHaveBeenCalledOnce();
  }
});
it("仅允许工作台主框架发起登录请求", () => {
  const { owner, guests } = fixture();
  const handlers = new Map();
  registerMcodeLogin({
    app: new EventEmitter(),
    ipcMain: { handle: (key: string, fn: unknown) => handlers.set(key, fn) },
    getWindow: () => ({ webContents: owner }),
    dir,
    guests,
  });
  for (const fn of handlers.values()) {
    expect(() => fn({ sender: owner, senderFrame: {} })).toThrow("Agent 管理");
    expect(() => fn({ sender: {}, senderFrame: owner.mainFrame })).toThrow("Agent 管理");
  }
});
