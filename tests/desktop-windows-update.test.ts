import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { generateKeyPairSync, sign } from "node:crypto";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
const load = createRequire(import.meta.url);
const { createWindowsUpdater, verifyInstaller } = load("../desktop/lib/windows-update.cjs");
const { verify } = load("../desktop/lib/release-feed.cjs");
const { desktopBase, latestBeta, pluginUrl } = load("../desktop/lib/github-beta.cjs");
const { ownedKernel, transition } = load("../desktop/lib/windows-lifecycle.cjs");
const { runtimePaths, writeJson } = load("../desktop/lib/kernel-runtime.cjs");
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const channel = { publicKey };
const desktop = { version: "0.3.1", file: "DashBear-Setup-0.3.1-x64.exe", size: 2, sha512: "A".repeat(86) + "==" };
const envelope = (entry = desktop) => {
  const bytes = Buffer.from(JSON.stringify({ schemaVersion: 1, desktop: entry, plugins: [] }));
  return { payload: bytes.toString("base64"), signature: sign(null, bytes, privateKey).toString("base64") };
};
let home: string;
let file: string;
let publish = vi.fn(), notify = vi.fn();
const current = "0.3.0";
const make = (request: () => Promise<unknown>, idle = async () => {}) =>
  createWindowsUpdater(home, { directory: home, current, channel, request, publish, notify, idle, kernel: () => ({}), quit: vi.fn() });
beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), "dashbear-windows-check-"));
  file = path.join(home, "config.json");
  vi.stubEnv("DASHBEAR_KERNEL_CONFIG", file);
  vi.stubEnv("DASHBEAR_HOME", path.join(home, ".dashbear"));
  await writeFile(file, JSON.stringify({ callers: [{}] }));
  publish = vi.fn();
  notify = vi.fn();
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
});
afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  await rm(home, { recursive: true, force: true, maxRetries: 3 });
});
async function settle(updater: ReturnType<typeof make>) {
  for (let i = 0; i < 100 && updater.snapshot().progress; i++) await wait(5);
  expect(updater.snapshot().progress).toBeUndefined();
}
test("预发行渠道只选完整测试版，按版本比较并锁定两仓地址", async () => {
  const item = (tag_name: string) => ({ tag_name, prerelease: true, draft: false,
    assets: [{ name: "dashbear-win-x64.json", state: "uploaded" }] });
  const request = async () => Response.json([
    item("v0.1.9"), { ...item("v0.1.45"), draft: true }, item("v3.0.0"), item("v0.2.1"),
    item("v0.1.10"), { ...item("v0.1.56"), assets: [] },
  ]);
  expect(await latestBeta(request)).toBe("0.1.10");
  expect(desktopBase("0.1.10")).toBe("https://github.com/Lin-zhijie/dashbear-research/releases/download/v0.1.10/");
  expect(pluginUrl("literature", "0.1.1")).toBe("https://github.com/Lin-zhijie/dashbear-plugin-literature/releases/download/v0.1.1/dashbear-plugin-literature-0.1.1.tar.gz");
  expect(() => pluginUrl("../other", "0.1.1")).toThrow();
  expect(() => desktopBase("../../other")).toThrow();
  await expect(latestBeta(async () => Response.json([]))).rejects.toThrow("尚未找到");
});

test("首次 30 秒，重复聚焦不重置周期，成功 6 小时后补查，提醒不重复", async () => {
  const request = vi.fn(async () => envelope());
  const app = make(request);
  await app.start();
  await vi.advanceTimersByTimeAsync(29999);
  app.wake();
  expect(request).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await settle(app);
  expect(app.snapshot().available).toBe(true);
  expect(app.snapshot().plugin.action).toBe("install");
  expect(request).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(6 * 3600000 - 100);
  app.wake();
  expect(request).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(100);
  await settle(app);
  expect(request).toHaveBeenCalledTimes(2);
  expect(notify).toHaveBeenCalledTimes(1);
  await app.perform("auto-off");
  const restarted = make(request);
  await restarted.start();
  expect(restarted.snapshot().autoCheck).toBe(false);
  expect(restarted.snapshot().latest).toBe("0.3.1");
  await vi.advanceTimersByTimeAsync(7 * 3600000);
  expect(request).toHaveBeenCalledTimes(2);
  await restarted.perform("check");
  expect(request).toHaveBeenCalledTimes(3);
});
test("失败退避，慢请求期间的聚焦和手动检查共用在途请求", async () => {
  let finish!: (value: unknown) => void;
  const request = vi.fn<() => Promise<unknown>>(async () => { throw Error("离线"); });
  const app = make(request);
  await app.start();
  await app.perform("check");
  expect(app.snapshot().lastChecked).toBeUndefined();
  app.wake();
  await vi.advanceTimersByTimeAsync(900000 - 1);
  expect(request).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  await settle(app);
  expect(request).toHaveBeenCalledTimes(2);
  request.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  await vi.advanceTimersByTimeAsync(3600000);
  app.wake();
  await app.perform("check");
  expect(request).toHaveBeenCalledTimes(3);
  finish(envelope());
  await settle(app);
  expect(app.snapshot().error).toBe("");
});
test("签名、文件名和安装包摘要都须匹配", async () => {
  expect(() => verify({ ...envelope(), payload: "AQ==" }, channel)).toThrow(/签名/);
  expect(() => verify(envelope({ ...desktop, file: "../bad.exe" }), channel)).toThrow(/格式/);
  const exe = path.join(home, "test.exe");
  await writeFile(exe, "xx");
  await expect(verifyInstaller(exe, desktop)).rejects.toThrow(/校验/);
});
test("不能降级，聊天未完成时保留运行状态", async () => {
  const app = make(async () => envelope({ ...desktop, version: "0.2.1", file: "DashBear-Setup-0.2.1-x64.exe" }),
    async () => { throw Error("聊天未完成"); });
  await app.start();
  expect((await app.perform("check")).available).toBe(false);
  expect((await app.perform("install-plugin")).error).toContain("聊天未完成");
  expect(JSON.parse(await readFile(file, "utf8")).plugins).toBeUndefined();
});
test("只接续本安装监督的内核，安装器进程启动失败时恢复运行", async () => {
  const config = await load("../desktop/lib/config.cjs").getConfigSummary();
  const kernel = { refresh: async () => ({ state: "running" }), start: vi.fn(), stop: vi.fn() };
  await expect(ownedKernel(home, config, kernel)).rejects.toThrow(/其他安装/);
  await expect(ownedKernel(home, { ...config, runtime: { mode: "windows-task" } }, kernel)).rejects.toThrow(/系统任务/);
  await writeJson(runtimePaths(file).state, { projectRoot: home, configPath: file, kernelPid: process.pid, supervisorPid: process.pid });
  await expect(transition(home, home, current).handoff(kernel, { desktop, launch() { throw Error("spawn failed"); } }))
    .rejects.toThrow(/spawn failed/);
  expect(kernel.stop).toHaveBeenCalledOnce();
  expect(kernel.start).toHaveBeenCalledOnce();
  await expect(readFile(path.join(home, "pending-install.json"))).rejects.toMatchObject({ code: "ENOENT" });
});
