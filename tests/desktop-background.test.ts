import { afterEach, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const load = createRequire(import.meta.url);
const { createBackground, issuesFrom } = load("../desktop/lib/background.cjs");
const { decision, input } = load("../desktop/lib/chat/background-review.cjs");
const scope = { scopeId: "top_one", displayName: "实验课题", workspaceRoot: "/private/root" };
const config = { target: { provider: "claude", model: "small", effort: "medium" } };
const empty = { target: { provider: "", model: "", effort: "" } };
const issue = (id: string, mode = "review") => ({ id, code: "invalid_label", mode, summary: "保留旧值和快照" });
const dispose: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of dispose.reverse()) await cleanup();
  dispose.length = 0;
});

async function setup() {
  const dir = await mkdtemp(path.join(tmpdir(), "background-test-"));
  dispose.push(() => rm(dir, { recursive: true, force: true }));
  let current = [issue("first")];
  const handler = vi.fn(async (action, payload) => {
    if (action === "background.repair") current = current.filter(i => !payload.ids.includes(i.id));
    return { backgroundIssues: current };
  });
  const review = vi.fn(async ({ issues }) => ({
    ids: issues.filter((i: any) => i.mode === "review").map((i: any) => i.id), reason: "元数据不一致",
  }));
  const resolve = vi.fn(async (): Promise<typeof handler | undefined> => handler);
  const refresh = vi.fn();
  async function open(settings = config, online = true) {
    const service = createBackground({ dir, readConfig: async () => settings, resolve, review, refresh, delay: 5, backoff: 10 });
    dispose.push(() => service.close());
    await service.start();
    if (online) service.observe(1);
    return service;
  }
  const report = (s: any) => s.catalog(scope, "tool", { backgroundIssues: current });
  return { open, dir, handler, resolve, review, refresh, report, change: (next: typeof current) => { current = next; } };
}

async function waitStatus(s: any, status: string) {
  await vi.waitFor(async () => expect((await s.history())[0]?.status).toBe(status), { interval: 10, timeout: 4000 });
}

it("首次报告不等待处理，重复扫描与排序变化合并，受控修复后只刷新原课题", async () => {
  const f = await setup();
  const s = await f.open();
  const rows = [issue("a"), issue("b"), issue("c", "auto"), issue("d", "observe")];
  for (let i = 0; i < 50; i++) {
    f.change(i % 2 ? rows : [...rows].reverse());
    expect(f.report(s).backgroundManaged).toBe(true);
  }
  await waitStatus(s, "已保留");
  expect(f.review).toHaveBeenCalledTimes(1);
  expect(f.review.mock.calls[0]![0].issues).toHaveLength(4);
  expect(f.handler.mock.calls.map(c => c[0])).toEqual(["background.inspect", "background.repair"]);
  expect(f.handler.mock.calls[1]![1].ids.sort()).toEqual(["a", "b", "c"]);
  expect(f.refresh).toHaveBeenCalledWith(expect.objectContaining({ topicId: "top_one", pluginId: "tool" }));
  await s.close();
  const resumed = await f.open();
  f.report(resumed);
  await new Promise(r => setTimeout(r, 50));
  expect(f.review).toHaveBeenCalledTimes(1);
  expect(await readFile(path.join(f.dir, "background-issues.json"), "utf8")).not.toContain(scope.workspaceRoot);
});

it("无全局模型只汇总，配置后重查，暂停内核不派发，确定性修复也触发诊断", async () => {
  const f = await setup();
  const s = await f.open(empty);
  f.change([issue("known", "auto")]);
  expect(f.report(s).backgroundManaged).toBe(false);
  await waitStatus(s, "等待配置");
  await s.close();
  const next = await f.open(empty, false);
  next.configure(config);
  await new Promise(r => setTimeout(r, 30));
  expect(f.handler).not.toHaveBeenCalled();
  next.observe(2);
  await waitStatus(next, "已复查");
  expect(f.review).toHaveBeenCalledTimes(1);
  expect(f.handler).toHaveBeenCalledWith("background.repair", { ids: ["known"] });
});

it("报告和复查之间工作区已改绑，任务退出，不推理、不写入", async () => {
  const f = await setup();
  f.resolve.mockResolvedValueOnce(undefined);
  const s = await f.open();
  f.report(s);
  await waitStatus(s, "已保留");
  expect(f.review).not.toHaveBeenCalled();
  expect(f.handler).not.toHaveBeenCalled();
});

it("模型切换立即取消旧决定，恢复后必须重新核实", async () => {
  const f = await setup();
  let done!: () => void;
  f.review.mockImplementationOnce(async ({ signal }) => {
    await new Promise<void>(resolve => { done = resolve; });
    expect(signal.aborted).toBe(true);
    return { ids: ["first"], reason: "无效旧结果" };
  });
  const s = await f.open();
  f.report(s);
  await vi.waitFor(() => expect(f.review).toHaveBeenCalledTimes(1));
  s.configure(empty);
  done();
  await vi.waitFor(() => expect(s.busy).toBe(false));
  expect(f.handler).toHaveBeenCalledTimes(1);
  f.change([]);
  s.configure(config);
  await waitStatus(s, "已复查");
  expect(f.handler.mock.calls.map(a => a[0])).toEqual(["background.inspect", "background.inspect"]);
});

it("异常处理未通过复验只能有限重试，刷新不能重新开始计费", async () => {
  const f = await setup();
  f.handler.mockImplementation(async () => ({ backgroundIssues: [issue("first")] }));
  const s = await f.open();
  f.report(s);
  await waitStatus(s, "未完成");
  f.report(s);
  await new Promise(r => setTimeout(r, 60));
  expect(f.review).toHaveBeenCalledTimes(2);
  expect((await s.history()).map((a: any) => a.status)).not.toContain("已复查");
});

it("模型不可用时独立完成确定性修复，失败摘要不含调用正文", async () => {
  const f = await setup();
  f.change([issue("one"), issue("two", "auto")]);
  f.review.mockRejectedValue(Error("private-key"));
  const s = await f.open();
  f.report(s);
  await waitStatus(s, "未完成");
  expect(f.handler.mock.calls.filter(a => a[0] === "background.repair")).toEqual([["background.repair", { ids: ["two"] }]]);
  expect(JSON.stringify(await s.history())).not.toContain("private-key");
});

it("工作台和工具失败只以分类诊断，恢复后解除去重，记忆失败只送诊断且不递归调用", async () => {
  const f = await setup();
  const s = await f.open();
  const fail = () => s.tool("工作台", "tool", "top_one", Error("EACCES /secret/path"));
  fail(); fail();
  await waitStatus(s, "已保留");
  expect(f.review).toHaveBeenCalledTimes(1);
  expect(f.resolve).not.toHaveBeenCalled();
  expect(input(f.review.mock.calls[0]![0].issues)).not.toContain("secret");
  s.tool("工作台", "tool", "top_one");
  await waitStatus(s, "已复查");
  fail();
  await vi.waitFor(() => expect(f.review).toHaveBeenCalledTimes(2));
  await waitStatus(s, "已保留");
  s.memory({ topicId: "top_one", kind: "tidy" });
  s.memory({ topicId: "top_one", kind: "tidy" });
  await vi.waitFor(() => expect(f.review).toHaveBeenCalledTimes(3));
  expect(f.review.mock.calls.at(-1)![0].issues[0].code).toBe("tidy");
});

it("异常只投递最小摘要，拒绝非法选项和夹带路径的报告", () => {
  const list = issuesFrom({ backgroundIssues: [issue("private-id"), issue("secret", "observe")] });
  expect(input(list)).not.toContain("private-id");
  expect(decision(list, { approve: [0], reason: "metadata" }).ids).toEqual(["private-id"]);
  for (const approve of [[-1], [1], [0, 0], [2], ["0"]])
    expect(() => decision(list, { approve, reason: "metadata" })).toThrow();
  expect(() => decision(list, { approve: [0], reason: "metadata", command: "write" })).toThrow();
  for (const summary of ["C:\\private", "https://example.org", "a\nb", "x".repeat(161)])
    expect(() => issuesFrom({ backgroundIssues: [{ ...issue("a"), summary }] })).toThrow();
});

it("插件调用抛错也会诊断并主动发现、修复该课题的异常，绝不重放用户动作", async () => {
  const f = await setup();
  const s = await f.open();
  const { run } = load("../desktop/lib/tool-monitor.cjs").monitorTools({}, () => s);
  const action = vi.fn(async () => { throw Error("ENOENT /private/secret"); });
  await expect(run("tool", "save", null, action, { scope })).rejects.toThrow("ENOENT");
  await vi.waitFor(() => expect(f.refresh).toHaveBeenCalledTimes(1));
  expect(action).toHaveBeenCalledTimes(1);
  expect(f.review.mock.calls.map(([q]) => q.issues.map((i: any) => i.code))).toEqual([["missing"], ["invalid_label"]]);
  expect(f.handler.mock.calls.map(c => c[0])).toEqual(["background.inspect", "background.inspect", "background.repair"]);
  expect(JSON.stringify(await s.history())).not.toContain("private");
});

it("桌面与聊天入口覆盖返回失败、抛错和会话工具事件，嵌套失败只收费一次", async () => {
  const f = await setup();
  const s = await f.open();
  const handlers = new Map();
  const { ipc, run, frame } = load("../desktop/lib/tool-monitor.cjs").monitorTools({
    handle: (channel:string, method:unknown) => handlers.set(channel, method),
  }, () => s);
  const failure = { ok: false, error: { code: "PERMISSION_DENIED", message: "PRIVATE" } };
  ipc.handle("manager:read-topic-file", () => run("内置", "read", {}, async () => failure));
  ipc.handle("desk:request", () => { throw Error("BUSY PRIVATE"); });
  ipc.handle("browser:library", () => ({ isError: true }));
  ipc.handle("chat:request", () => ({ success: false }));
  expect(await handlers.get("manager:read-topic-file")({})).toBe(failure);
  await expect(handlers.get("desk:request")({}, "manage")).rejects.toThrow("BUSY");
  await handlers.get("browser:library")({});
  await handlers.get("chat:request")({}, "configureTopicMemory");
  const conversation = { sessionId: "PRIVATE", type: "appended" };
  for (const status of ["running", "cancelled", "declined", "failed", "failed"])
    frame({ ...conversation, message: { type: "tool", tool: { name: "PRIVATE", status, error: "PRIVATE" } } });
  frame({ ...conversation, message: { type: "error", text: "PRIVATE" } });
  await vi.waitFor(() => expect(f.review).toHaveBeenCalledTimes(6), { timeout: 5000 });
  expect(f.review.mock.calls.map(([q]) => q.issues[0].code).sort())
    .toEqual(["busy", "denied", "failed", "failed", "failed", "failed"]);
  await s.close();
  expect(await readFile(path.join(f.dir,"background-issues.json"),"utf8")).not.toContain("PRIVATE");
});

it("同一工具立即成功也要诊断先前失败，后续新异常仍然会触发", async () => {
  const f = await setup();
  const s = await f.open();
  s.tool("管理台", "read", undefined, Error("ENOENT"));
  s.tool("管理台", "read");
  await waitStatus(s, "已复查");
  expect(f.review).toHaveBeenCalledTimes(1);
  s.tool("管理台", "read", undefined, Error("ENOENT"));
  await waitStatus(s, "已保留");
  expect(f.review).toHaveBeenCalledTimes(2);
});

it("清单格式错误或复查失败也会诊断，异常处理自身不无限派发", async () => {
  const f = await setup();
  const s = await f.open();
  f.handler.mockRejectedValue(Error("broken"));
  expect(s.catalog(scope,"tool",{ backgroundIssues: "broken" }).backgroundManaged).toBe(false);
  await waitStatus(s, "已保留");
  f.report(s);
  await waitStatus(s, "未完成");
  expect(f.review.mock.calls.map(([q]) => q.issues[0].code)).toEqual(["invalid", "inspect"]);
  expect(f.handler.mock.calls.some(([a]) => a === "background.repair")).toBe(false);
});

it("内核 MCP 与 CLI 失败经过脱敏投递，同一异常去重，恢复后重新诊断，重开不重复", async () => {
  const f = await setup();
  const s = await f.open();
  const { observeToolFailures } = await import("../src/audit/tool-incidents.js");
  const { MemoryTraceSink } = await import("../src/audit/trace.js");
  const configPath = path.join(f.dir, "kernel.json");
  const { watchKernelFaults } = load("../desktop/lib/tool-monitor.cjs");
  const stop = watchKernelFaults(configPath, s, 15);
  dispose.push(async () => stop());
  const audit = new MemoryTraceSink();
  const sink = observeToolFailures(configPath, audit);
  const fault = { traceId: "private", callerId: "private", callerKind: "external-agent", tool: "private",
    status: "error", input: { token: "private" }, error: { code: "NOT_FOUND", message: "private" },
    steps: [], startedAt: "", durationMs: 1 } as const;
  await sink.write({ ...fault, steps: [], callerKind: "user-ui" });
  await sink.write({ ...fault, steps: [] });
  await sink.write({ ...fault, steps: [] });
  await waitStatus(s, "已保留");
  expect(f.review).toHaveBeenCalledTimes(1);
  await sink.write({ ...fault, steps: [], status: "ok" });
  await sink.write({ ...fault, steps: [] });
  await vi.waitFor(() => expect(f.review).toHaveBeenCalledTimes(2), { timeout: 5000 });
  await vi.waitFor(() => expect(s.busy).toBe(false));
  expect(audit.records).toHaveLength(5);
  const text = await readFile(configPath + ".tool-faults.json", "utf8");
  expect(text).not.toContain("private");
  expect(JSON.parse(text)).toHaveLength(2);
  stop();
  await s.close();
  const reopened = await f.open();
  await reopened.kernel(JSON.parse(text));
  await new Promise(r => setTimeout(r, 50));
  expect(f.review).toHaveBeenCalledTimes(2);
});

it("同一入口在合并窗口内发生多类故障，分别处理且各自去重", async () => {
  const f = await setup();
  const s = await f.open();
  for (const code of ["ENOENT", "EACCES", "ENOENT", "EACCES"]) {
    s.tool("管理台", "read", "top_one", { code });
  }
  await vi.waitFor(() => expect(f.review).toHaveBeenCalledTimes(2));
  expect(f.review.mock.calls.map(([q]) => q.issues[0].code).sort()).toEqual(["denied", "missing"]);
  s.tool("管理台", "read", "top_one");
  await waitStatus(s, "已复查");
  s.tool("管理台", "read", "top_one", { code: "EACCES" });
  await vi.waitFor(() => expect(f.review).toHaveBeenCalledTimes(3));
});

it("登记服务临时出错时只送通用复查异常，重试耗尽不投递插件正文", async () => {
  const f = await setup();
  const s = await f.open();
  f.resolve.mockRejectedValue(Error("PRIVATE"));
  f.report(s);
  await waitStatus(s, "未完成");
  expect(f.review).toHaveBeenCalledTimes(1);
  expect(f.review.mock.calls[0]![0].issues[0]).toMatchObject({ mode: "observe", code: "inspect" });
  expect(f.handler).not.toHaveBeenCalled();
  expect(JSON.stringify(await s.history())).not.toContain("PRIVATE");
});
