import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { desktopDir, workbenchDir } from "../shared/dashbear-home.cjs";

const require = createRequire(import.meta.url);
const { microphonePermissions, registerSpeech } = require("../desktop/lib/speech/ipc.cjs");
const { createSpeech, settings } = require("../desktop/lib/speech/service.cjs");
const { obtain, files, downloadBytes } = require("../desktop/lib/speech/package.cjs");
const { segments, formatTranscript, decode } = require("../desktop/lib/speech/recognize.cjs");

const roots: string[] = [];
async function temp() {
  const root = await mkdtemp(join(tmpdir(), "db-voice-"));
  roots.push(root);
  return root;
}
afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

const sample = { id: "fragment", topicId: "topic", sessionId: "here", pcm: new Float32Array([.5]) };
const prefs = { enabled: true, cleanup: true, terms: " DashBear \nORCA\nDashBear" };

it.each(["default", "custom", "profile"])("语音偏好与下载跟随工作台目录，卸载只保留偏好 (%s)", async mode => {
  const user = await temp();
  const env = { USERPROFILE: user, HOME: user, APPDATA: join(user, "roaming"), LOCALAPPDATA: join(user, "local"),
    ...(mode === "custom" && { DASHBEAR_HOME: join(user, "自定义目录") }),
    ...(mode === "profile" && { DASHBEAR_USER_DATA_DIR: join(user, "isolated") }) };
  const base = mode === "default" ? ".dashbear" : mode === "custom" ? "自定义目录" : "isolated";
  const speech = join(user, base, "workbench", "speech");
  const sender = { mainFrame: {}, isDestroyed: () => false, send: vi.fn() };
  const handle = vi.fn();
  const session = { defaultSession: { setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn() } };
  // Stop at a partial response, before unpacking. No microphone, network or native runtime.
  const net = { fetch: vi.fn(async () => new Response("partial")) };
  registerSpeech({ ipcMain: { handle }, app: new EventEmitter(), powerMonitor: new EventEmitter(), session, net },
    () => ({ webContents: sender }), workbenchDir(desktopDir(env), env), vi.fn());
  const call = (op: string, value?: unknown) => handle.mock.calls.find(([name]) => name === "speech:" + op)![1](
    { sender, senderFrame: sender.mainFrame }, value);
  const state = await call("state");
  expect(await readdir(user)).toEqual([]);
  await call("configure", prefs);
  expect(JSON.parse(await readFile(join(speech, "preferences.json"), "utf8")).terms).toBe("DashBear\nORCA");
  if (state.supported) {
    expect(await call("install")).toMatchObject({ installed: false, cached: true });
    expect(await readFile(join(speech, "downloads", files[0].file), "utf8")).toBe("partial");
  }
  await call("uninstall");
  expect(await readdir(speech)).toEqual(["preferences.json"]);
  expect(await readdir(user)).toEqual([base]);
});

async function fixture(ready = true) {
  const run = vi.fn(async (_: Float32Array | null, signal: AbortSignal) => {
    signal.throwIfAborted();
    return "大熊。";
  });
  const close = vi.fn();
  const pkg = { model: "test", release: "fixed", downloadBytes: 1, ready: async () => ready,
    install: vi.fn(async (_: string, { probe, signal }: any) => { await probe("", signal); ready = true; }) };
  const prepareWorker = vi.fn(() => ({ run, close }));
  const polish = vi.fn(async () => ({ text: "DashBear。" }));
  const options = { root: await temp(), supported: true, pkg, prepareWorker, polish, emit: vi.fn() };
  return { service: createSpeech(options), options, run, close };
}

it("启动不安装，显式安装先验证可加载，卸载保留设置，不预热", async () => {
  const { service, options, run } = await fixture(false);
  expect((await service.current()).settings).toEqual({ enabled: true, cleanup: true, terms: "" });
  await expect(service.arm()).rejects.toThrow("安装");
  expect(options.prepareWorker).not.toHaveBeenCalled();
  await service.configure(prefs);
  await Promise.all([service.install(), service.install()]);
  expect(options.pkg.install).toHaveBeenCalledTimes(1);
  expect(run).toHaveBeenCalledWith(null, expect.any(AbortSignal));
  expect((await service.current()).installed).toBe(true);
  expect(await service.uninstall()).toMatchObject({ installed: false, settings: { terms: "DashBear\nORCA" } });
  expect((await createSpeech(options).current()).settings.terms).toBe("DashBear\nORCA");
});

it("预热期间不识别，结束只调用一次后台，词库不直接改动原稿", async () => {
  const { service, options, run } = await fixture();
  await service.configure(prefs);
  await service.arm();
  expect(run).not.toHaveBeenCalled();
  expect(options.polish).not.toHaveBeenCalled();
  await expect(service.uninstall()).rejects.toThrow("结束");
  expect(await service.transcribe(sample)).toEqual({ text: "DashBear。", original: "大熊。" });
  expect(options.prepareWorker).toHaveBeenCalledTimes(1);
  expect(run).toHaveBeenCalledTimes(1);
  expect(options.polish).toHaveBeenCalledTimes(1);
  expect(options.polish).toHaveBeenCalledWith(expect.objectContaining({
    sessionId: "here", topicId: "topic", text: "大熊。", vocabulary: ["DashBear", "ORCA"],
  }));
});

it("关闭整理后纯本地，旧模型覆盖项不再生效，失败时保留原文", async () => {
  const { service, options } = await fixture();
  const file = join(options.root, "preferences.json");
  await writeFile(file, JSON.stringify({ ...prefs, target: { provider: "old", model: "retired" } }));
  expect((await service.current()).settings).toEqual({ enabled: true, cleanup: true, terms: "DashBear\nORCA" });
  await service.configure({ ...prefs, cleanup: false });
  expect(await service.transcribe(sample)).toEqual({ text: "大熊。" });
  expect(options.polish).not.toHaveBeenCalled();
  await service.configure({ ...prefs, target: { provider: "codex", model: "model", effort: "high" } });
  options.polish.mockRejectedValueOnce(Error("do not leak"));
  expect(await service.transcribe(sample)).toEqual({ text: "大熊。", warning: expect.stringContaining("保留") });
  expect(options.polish.mock.calls[0]).toBeDefined();
  expect(options.polish.mock.calls[0]?.at(0)).not.toHaveProperty("target");
  expect(JSON.parse(await readFile(file, "utf8"))).not.toHaveProperty("target");
  expect(() => settings({ ...prefs, terms: "a".repeat(101) })).toThrow("最多");
});

it("取消停止预热和处理中任务，拒绝并发提交，不把已取消的原文交给 AI", async () => {
  const { service, options, close } = await fixture();
  await service.arm();
  service.cancel();
  expect(close).toHaveBeenCalledTimes(1);
  const running = service.transcribe(sample);
  const duplicate = service.transcribe(sample);
  service.cancel(sample.id);
  await expect(duplicate).rejects.toThrow("上一段");
  await expect(running).rejects.toThrow();
  expect(options.polish).not.toHaveBeenCalled();
  await service.arm();
  await expect(service.transcribe({ ...sample, pcm: [] })).rejects.toThrow("录音无效");
  expect(close).toHaveBeenCalledTimes(2);
});

it("只给可见主窗口主帧的一次音频请求授权", () => {
  let request: any, check: any;
  const wc = { getURL: () => "file:///app/index.html" };
  const win = { isDestroyed: () => false, isVisible: () => true, webContents: wc };
  const permit = microphonePermissions({
    setPermissionCheckHandler: (fn: any) => { check = fn; },
    setPermissionRequestHandler: (fn: any) => { request = fn; },
  }, () => win);
  const details = { isMainFrame: true, mediaType: "audio", requestingUrl: wc.getURL(), mediaTypes: ["audio"] };
  const ask = (d = details) => { const reply = vi.fn(); request(wc, "media", reply, d); return reply.mock.calls[0]?.[0]; };
  expect(ask()).toBe(false);
  permit(true);
  expect(check(wc, "media", "", details)).toBe(true);
  expect(check({}, "media", "", details)).toBe(false);
  expect(ask({ ...details, isMainFrame: false })).toBe(false);
  expect(ask({ ...details, mediaTypes: ["audio", "video"] })).toBe(false);
  expect(ask()).toBe(true);
  expect(ask()).toBe(false);
});

it("断点续传只接受正确区间，下载和导入均校验摘要", async () => {
  const root = await temp();
  const file = join(root, "part");
  const entry = { url: "https://example.invalid/package", file: "original", size: 6,
    hash: createHash("sha256").update("abcdef").digest("hex") };
  const fetch = vi.fn(async () => new Response("def", { status: 206, headers: { "Content-Range": "bytes 3-5/6" } }));
  const options = { fetch, progress: vi.fn(), signal: new AbortController().signal };
  await writeFile(file, "abc");
  await obtain(entry, file, options);
  expect(fetch).toHaveBeenCalledWith(entry.url, expect.objectContaining({ headers: { Range: "bytes=3-" }, credentials: "omit" }));
  expect(await readFile(file, "utf8")).toBe("abcdef");
  await writeFile(file, "ab");
  await expect(obtain(entry, file, options)).rejects.toThrow("下载失败");
  expect(await readFile(file, "utf8")).toBe("ab");
  fetch.mockResolvedValueOnce(new Response("abcdef"));
  await obtain(entry, file, options);
  await writeFile(join(root, entry.file), "broken");
  await expect(obtain(entry, file, { ...options, source: root })).rejects.toThrow("校验失败");
  await expect(readFile(file)).rejects.toMatchObject({ code: "ENOENT" });
  expect(downloadBytes).toBe(145733272);
  expect(files.every((item: any) => item.url.startsWith("https:") && /^[0-9a-f]{64}$/.test(item.hash))).toBe(true);
});

it("长语音在停顿处分段，不丢失样本，保留英文边界且清除中文标点空格", () => {
  const pcm = new Float32Array(16000 * 60).fill(.1);
  pcm.fill(0, 16000 * 21, 16000 * 22);
  const slices: Float32Array[] = [...segments(pcm)];
  expect(slices[0]!.length / 16000).toBeCloseTo(21.95);
  expect(slices.reduce((n, a) => n + a.length, 0)).toBe(pcm.length);
  expect(slices.every(s => s.length <= 16000 * 28)).toBe(true);
  expect(formatTranscript(["一， 二。", "Hello", "world", "。"])).toBe("一，二。Hello world。");
  expect(decode({}, new Float32Array(16000))).toBe("");
});
