import { afterEach, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { formatLink } from "../src/domain/links.js";
import { subscribeSessionPane } from "../desktop/renderer-src/views/sessions/session-pane-bus.js";
import type { PaneRequest, PaneReceipt } from "../desktop/renderer-src/chat-types.js";

const load = createRequire(import.meta.url);
const { Host } = load("../desktop/lib/chat/host.cjs");
const { roleTools } = load("../desktop/lib/chat/role-tools.cjs");
const { paneRequests } = load("../desktop/lib/chat/pane-requests.cjs");
const topicId = "top_one";
const scope = { topicId, sessionId: "chat", messageId: "user" };
const report = formatLink({ type: "report", topicId, path: "reports/交付 A/README.md" });
const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const f of cleanups.splice(0)) f();
  vi.useRealTimers();
  vi.doUnmock("react");
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();

});

async function setup() {
  const ipcRenderer = Object.assign(new EventEmitter(), {
    invoke: vi.fn(async (channel: string, op: string, data: any) => {
      expect([channel, op]).toEqual(["chat:request", "paneReceipt"]);
      return panes.receipt(data);
    }),
  });
  const panes = paneRequests(({ openPane }: any) => ipcRenderer.emit("chat:open-pane", {}, openPane));
  let chat: any;
  const contextBridge = { exposeInMainWorld: (_: string, api: any) => { chat = api.chat; } };
  runInNewContext(await readFile("desktop/preload.cjs", "utf8"), { require: () => ({ contextBridge, ipcRenderer }) });
  const bridge = {
    chat, openExternalUrl: vi.fn(), validateLinkFile: vi.fn(async () => true),
    listTopicReports: vi.fn(async () => ({ items: [{ key: "reports/交付 A", primaryPath: "reports/交付 A/README.md" }] })),
    getRun: vi.fn(async (id: string) => ({ run: { id, topicId } })),
    pluginInvoke: vi.fn(async () => ({ kind: "pdf", path: "maps/a.pdf", title: "图集" })),
  };
  vi.stubGlobal("window", Object.assign(new EventTarget(), { dashbear: bridge }));
  vi.doMock("react", () => ({
    useCallback: (fn: Function) => fn, useLayoutEffect: (fn: Function) => fn(),
    useEffect(fn: Function) { const remove = fn(); if (remove) cleanups.push(remove); },
    useRef: (current: unknown) => ({ current }), useState: () => [undefined, vi.fn()],
  }));
  const { useResourceNavigation } = await import("../desktop/renderer-src/resource-navigation.js");
  const navigate = vi.fn(), remember = vi.fn(), toast = vi.fn();
  const guard = vi.fn((_scope: PaneRequest, _page?: string): PaneReceipt | undefined => undefined);
  const options = {
    topicId, module: "sessions" as const, navigate, remember, toast, paneGuard: guard,
    topics: [topicId, "top_other"].map(id => ({ id })),
    plugins: [{ enabled: true, manifest: { id: "atlas", displayName: "地图", workspaceDir: "maps",
      ui: { mode: "iframe", links: [{ kind: "pdf", label: "图集" }] } } }],
  };
  const nav = useResourceNavigation(options as any);
  const open = (href: string, current = () => true) => panes.open({ ...scope, href }, undefined, current);
  return { open, panes, guard, navigate, remember, toast, bridge, nav, ipcRenderer };
}

it("真实聊天连接 → 工具 → 预加载 → 导航，列表和套件报告沿用提问的会话与消息", async () => {
  const { panes, navigate, remember, bridge } = await setup();
  const dir = await mkdtemp(join(tmpdir(), "db-pane-"));
  let pending = Promise.withResolvers<void>();
  const host = new Host(dir, () => {}, () => ({ send: () => pending.promise, close() {} }));
  host.openPane = panes.open;
  let tools: any;
  try {
    const { bot } = await host.call("listBotSessions", topicId, dir);
    const sessionId = bot.homeChatId;
    const receipt = await host.call("sendMessage", {
      topicId, sessionId, text: "请在侧栏打开报告", clientOperationId: randomUUID(),
    }, dir);
    const live = host.live.get(sessionId);
    tools = await roleTools(live.connection);
    const invoke = (href: string) => tools.request({ name: "dashbear_open_pane", arguments: { href } });
    for (const href of ["dashbear://view/reports", report]) {
      expect((await invoke(href)).content[0].text).toContain("已接收");
    }
    expect(navigate.mock.calls).toEqual([
      [{ kind: "topic", topicId, module: "reports" }, "push", sessionId],
      [{ kind: "topic", topicId, module: "reports", reportKey: "reports/交付 A" }, "push", sessionId,
        { items: [{ key: "reports/交付 A", primaryPath: "reports/交付 A/README.md" }] }],
    ]);
    expect(remember).toHaveBeenLastCalledWith({
      kind: "topic", topicId, module: "sessions", chat: { sessionId, messageId: receipt.messageId },
    });
    expect(bridge.listTopicReports).toHaveBeenCalledExactlyOnceWith(topicId);
    expect(bridge.openExternalUrl).not.toHaveBeenCalled();
    const delayed = Promise.withResolvers<any>();
    bridge.listTopicReports.mockReturnValueOnce(delayed.promise);
    const stale = invoke(report);
    await vi.waitFor(() => expect(bridge.listTopicReports).toHaveBeenCalledTimes(2));
    pending.resolve();
    await vi.waitFor(() => expect(live.s.status).toBe("idle"));
    delayed.resolve({ items: [{ key: "reports/交付 A/README.md" }] });
    expect((await stale).isError).toBe(true);
    pending = Promise.withResolvers<void>();
    await host.call("sendMessage", { topicId, sessionId, text: "内部交接", internalDispatch: true,
      clientOperationId: randomUUID() }, dir);
    expect((await invoke(report)).content[0].text).toContain("用户发起");
    expect(navigate).toHaveBeenCalledTimes(2);
  } finally {
    pending.resolve();
    tools?.close();
    await host.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it("锚点、页码和插件入口按原路由分发，未挂载的接收者不报告成功", async () => {
  const { open, navigate, bridge } = await setup();
  const events: any[] = [];
  const unsubscribe = subscribeSessionPane(item => { events.push(item); item.onReveal?.(); });
  try {
    for (const page of ["overview", "tasks", "git", "files", "plugin/atlas"]) {
      await open("dashbear://view/" + page);
      expect(navigate).toHaveBeenLastCalledWith({ kind: "topic", topicId, module: page.replace("/", ":") }, "push", "chat");
    }
    await open("dashbear://file/docs%2Ftest.md#L42");
    await open("dashbear://plugin/atlas/pdf/figure?page=8#target");
    await open("dashbear://view/terminal");
    expect(events).toMatchObject([
      { topicId, sourceSessionId: "chat", kind: "file", path: "docs/test.md", anchor: "L42" },
      { topicId, sourceSessionId: "chat", kind: "artifact", item: { page: 8, anchor: "target", key: "figure" } },
      { topicId, sourceSessionId: "chat", kind: "terminal" },
    ]);
    expect(bridge.validateLinkFile).toHaveBeenCalledExactlyOnceWith(topicId, "docs/test.md");
  } finally { unsubscribe(); }
  await expect(open("dashbear://view/terminal")).rejects.toThrow("不可见");
});

it("手动点击和助手定位都在任务页打开教材章节，只有省略路径才读任务首页", async () => {
  const { open, navigate, remember, guard } = await setup();
  const runId = "run_one", path = "artifacts/教材/第五册.md", anchor = "表 III";
  const href = formatLink({ type: "run", runId, topicId, path, anchor });
  const events = vi.fn();
  const unsubscribe = subscribeSessionPane(events);
  try {
    await open(href);
    const destination = { kind: "topic", topicId, module: "tasks",
      object: { key: runId, path, anchor }, tasks: { runId, docPath: path, detailTab: "files" } };
    expect(navigate).toHaveBeenLastCalledWith(destination, "push", "chat");
    expect(guard).toHaveBeenLastCalledWith(expect.objectContaining(scope), "tasks");
    expect(remember).toHaveBeenCalledWith({ kind: "topic", topicId, module: "sessions",
      chat: { sessionId: "chat", messageId: "user" } });
    window.dispatchEvent(new CustomEvent("dashbear:open-link", { detail: { ...scope, href } }));
    await vi.waitFor(() => expect(navigate).toHaveBeenCalledTimes(2));
    expect(navigate.mock.calls[1]![0]).toEqual(destination);
    await open("dashbear://run/" + runId);
    expect(navigate).toHaveBeenLastCalledWith(expect.objectContaining({
      module: "tasks", tasks: { runId, docPath: "README.md", detailTab: "files" },
    }), "push", "chat");
    expect(events).not.toHaveBeenCalled();
  } finally { unsubscribe(); }
});

it("同一产物的预览被拒绝时交还所属工作台，不把附带的文件冒充预览", async () => {
  const { open, navigate, bridge } = await setup();
  const events = vi.fn();
  const unsubscribe = subscribeSessionPane(events);
  try {
    bridge.pluginInvoke.mockRejectedValueOnce(Error("无预览"));
    await open("dashbear://plugin/atlas/pdf/item?path=maps%2Fother.pdf");
    expect(navigate).toHaveBeenLastCalledWith(expect.objectContaining({
      module: "plugin:atlas", object: expect.objectContaining({kind:"pdf",key:"item",path:"maps/other.pdf"}),
    }), "push", "chat");
    expect(events).not.toHaveBeenCalled();
    expect(bridge.validateLinkFile).not.toHaveBeenCalled();
  } finally { unsubscribe(); }
});

it("任务页被其他会话占用或任务归属不符时，定位失败且不退回概览", async () => {
  const { open, navigate, guard, bridge } = await setup();
  guard.mockImplementation((_, page) => page === "tasks" ? "busy" : undefined);
  await expect(open("dashbear://run/run_one")).rejects.toThrow("其他会话");
  guard.mockReturnValue(undefined);
  bridge.getRun.mockResolvedValueOnce({ run: { id: "run_one", topicId: "top_other" } });
  await expect(open("dashbear://run/run_one")).rejects.toThrow("无法定位");
  expect(navigate).not.toHaveBeenCalled();
});

it("拒绝切换聊天、网页、越界路径和跨课题；找不到材料或已有草稿时不冒报成功", async () => {
  const { open, guard, navigate, bridge } = await setup();
  for (const href of ["https://example.org", "dashbear://session/chat", "dashbear://file/a?topic=top_other",
    "dashbear://file/%2e%2e%2Fetc", "dashbear://report/reports%2Fmissing.md", "dashbear://view/plugin/missing"]) {
    await expect(open(href)).rejects.toThrow();
  }
  expect(bridge.openExternalUrl).not.toHaveBeenCalled();
  expect(bridge.validateLinkFile).not.toHaveBeenCalled();
  guard.mockReturnValueOnce("hidden");
  await expect(open(report)).rejects.toThrow("不可见");
  guard.mockImplementation((_, page) => page === "reports" ? "editing" : undefined);
  await expect(open(report)).rejects.toThrow("草稿");
  guard.mockImplementation((_, page) => page === "reports" ? "busy" : undefined);
  await expect(open(report)).rejects.toThrow("其他会话");
  expect(navigate).not.toHaveBeenCalled();
});

it("切走或手动导航后丢弃慢回包，窗口不重放旧定位", async () => {
  const { open, guard, navigate, bridge, nav } = await setup();
  const wait = Promise.withResolvers<any>();
  bridge.listTopicReports.mockReturnValueOnce(wait.promise);
  const stale = open(report);
  nav.dismiss();
  wait.resolve({ items: [{ key: "reports/交付 A/README.md" }] });
  await expect(stale).rejects.toThrow("已变化");
  guard.mockReturnValueOnce(undefined).mockReturnValue("hidden");
  await expect(open(report)).rejects.toThrow("不可见");
  expect(navigate).not.toHaveBeenCalled();
});

it("真实聊天子进程经主窗口领取定位，拒绝子框架冒领，重读历史不会触发", async () => {
  const { navigate, ipcRenderer } = await setup();
  const dir = await mkdtemp(join(tmpdir(), "db-pane-ipc-"));
  const root = join(dir, "topic");
  await mkdir(join(root, ".dashbear"), { recursive: true });
  await writeFile(join(root, ".dashbear", "topic-auth.json"), JSON.stringify({
    protocol: "dashbear-topic-auth/v1", topicId, workspaceRoot: root, status: "active",
    managedBy: "dashbear-research-kernel", nonce: "test", issuedAt: new Date().toISOString(),
  }));
  vi.stubEnv("DASHBEAR_HOME", join(dir, "profile"));
  vi.stubEnv("DASHBEAR_USER_DATA_DIR", dir);
  vi.stubEnv("DASHBEAR_SMOKE_WORKSPACE", root);
  vi.stubEnv("DASHBEAR_DESKTOP_SMOKE_SCREENSHOT", join(dir, "unused.png"));
  vi.stubEnv("DASHBEAR_CHAT_FIXTURE", "1");
  let handle!: Function;
  const sender = { isDestroyed: () => false, mainFrame: {}, send: (channel: string, data: any) => {
    ipcRenderer.emit(channel, {}, data);
  } };
  const { registerChat } = load("../desktop/lib/chat/ipc.cjs");
  const shutdown = registerChat({
    app: { getPath: () => dir }, ipcMain: { handle: (_name: string, fn: Function) => { handle = fn; } },
  }, () => ({ webContents: sender }), async () => ({ id: topicId, status: "active", workspaceRoot: root }));
  const call = (op: string, input: unknown) => handle({ sender, senderFrame: sender.mainFrame }, op, input);
  ipcRenderer.invoke.mockImplementation(async (_, op, input) => call(op, input));
  try {
    const { bot } = await call("listBotSessions", topicId);
    const sessionId = bot.homeChatId;
    await expect(handle({ sender, senderFrame: {} }, "paneReceipt", {})).rejects.toThrow("入口");
    await call("sendMessage", { topicId, sessionId, text: "从右栏打开报告列表 · 导航回执", clientOperationId: randomUUID() });
    const read = () => call("getSnapshot", { topicId, sessionId });
    await vi.waitFor(async () => {
      const result = await read();
      expect(result.messages.at(-1)).toMatchObject({ type: "assistant", settled: true, text: expect.stringContaining("已接收") });
    }, { timeout: 5000 });
    await read();
    expect(navigate).toHaveBeenCalledExactlyOnceWith({ kind: "topic", topicId, module: "reports" }, "push", sessionId);
    expect(ipcRenderer.invoke.mock.calls.map(([, , item]) => item.status)).toEqual(["claim", "accepted"]);
  } finally {
    await shutdown();
    await rm(dir, { recursive: true, force: true });
  }
}, 15000);

it("单次回执只在原轮有效，超时、取消和重复领取不生效", async () => {
  vi.useFakeTimers();
  let id: string;
  const broker = paneRequests(({ openPane }: any) => { id = openPane.id; });
  const receipt = (status: string) => broker.receipt({ id, status });
  const run = (signal?: AbortSignal) => broker.open({ ...scope, href: report }, signal, () => true);
  const task = run();
  expect(receipt("accepted")).toBe(false);
  expect(receipt("claim")).toBe(true);
  expect(receipt("claim")).toBe(false);
  expect(receipt("accepted")).toBe(true);
  await expect(task).resolves.toContain("已接收");
  expect(receipt("claim")).toBe(false);
  const controller = new AbortController();
  const aborted = run(controller.signal);
  controller.abort();
  await expect(aborted).rejects.toThrow("已变化");
  const expired = run();
  vi.advanceTimersByTime(12001);
  await expect(expired).rejects.toThrow("未收到");
  expect(receipt("claim")).toBe(false);
});
