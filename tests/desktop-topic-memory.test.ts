import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate as next } from "node:timers/promises";
import { EventEmitter } from "node:events";
import { runInNewContext } from "node:vm";

const load = createRequire(import.meta.url);
const { Host } = load("../desktop/lib/chat/host.cjs");
const { contextBlocks, resetDeltaState } = load("../desktop/lib/chat/bot-context.cjs");
const { defaults, schedule, batches } = load("../desktop/lib/chat/memory-maintenance.cjs");
const { MemoryStore } = load("../desktop/lib/chat/memory-store.cjs");
const topicId = "top_memory_test";
let dir: string, root: string, home: string, host: any;
const calls: string[][] = [];
let verifyRoot: string;
const cli = vi.fn(async (_task: any): Promise<any[]> => []);

function start() {
  host = new Host(dir, undefined, (s: any, _: string, emit: Function) => {
    const adapter: any = {
      session: s, codex: true,
      async prepare() {
        if (!s.nativeId) emit({ type: "native", id: randomUUID() });
      },
      async send(text: string) {
        calls.push(contextBlocks(adapter, text).map((b: any) => b.text));
        if (text === "模拟压缩") {
          resetDeltaState(adapter);
          emit({ type: "compacted" });
        }
        if (text === "模拟失败") throw Error("未完成");
        if (text === "模拟等待") return new Promise<void>(() => {});
        emit({ type: "text", delta: "已确认", phase: "final_answer" });
      },
      async close() {},
    };
    return adapter;
  }, undefined, undefined, undefined, undefined, async () => verifyRoot);
  host.memory.runCli = cli;
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "db-topic-memory-"));
  root = verifyRoot = join(dir, "topic");
  await mkdir(root);
  calls.length = 0;
  cli.mockReset();
  start();
  home = (await host.call("listBotSessions", topicId, root)).bot.homeChatId;
});
afterEach(async () => {
  await host.close();
  vi.useRealTimers();
  await rm(dir, { recursive: true, force: true });
});

const read = () => host.call("readTopicMemory", { topicId }, root);
const inherit = { provider: "", model: "", effort: "" };
const globalAgent = { provider: "codex", model: "route/a", effort: "medium" };
const setBackground = async (target: typeof globalAgent) => host.call("configureBackgroundAgent", {
  version: (await host.call("readBackgroundAgent")).version, target,
});
const edit = async (change: any, version?: string) => host.call("editTopicMemory",
  { topicId, version: version ?? (await read()).version, change }, root);
async function configure(values: any = {}) {
  const view = await read();
  return host.call("configureTopicMemory", {
    topicId, settingsVersion: view.settingsVersion,
    settings: { ...view.settings, enabled: true, provider: "claude", ...values },
  }, root);
}
async function send(text: string, sessionId = home) {
  await host.call("sendMessage", { topicId, sessionId, text, clientOperationId: randomUUID() }, root);
  await next();
  return calls.at(-1)?.join("\n") ?? "";
}
const state = () => host.memory.topics.get(topicId);
async function drain() {
  await next();
  await host.memory.task;
  await next();
}
async function extractNow() {
  state().data.q.idleAt = Date.now() - 1;
  host.memory.wake();
  await drain();
}

it("初次全量、热续聊零重复，星标不重发，修改、撤销和跨重启按成功回执增量投递", async () => {
  await edit({ op: "add", text: "按站点拆分" });
  expect(await send("关闭时")).not.toContain("站点");
  await configure();
  await edit({ op: "add", starred: true, text: "保留中文图例" });
  expect(await send("第一轮")).toContain("M001 按站点拆分\nM002 保留中文图例");
  expect(await send("第二轮")).toBe("");
  await edit({ op: "star", id: "M001", starred: true });
  expect(await send("仅收藏")).toBe("");
  await edit({ op: "edit", id: "M001", text: "按区域拆分" });
  await send("模拟失败");
  const retry = await send("失败后补发");
  expect(retry).toContain("修订 M001 按区域拆分");
  expect(retry).not.toContain("图例");
  await host.close();
  start();
  expect(await send("重启续聊")).not.toContain("课题记忆");
  await edit({ op: "archive", id: "M001" });
  expect(await send("归档")).toContain("撤销 M001");
  await configure({ enabled: false });
  expect(await send("关闭")).toContain("撤销 M002");
  expect(await send("继续")).not.toContain("课题记忆");
  expect(cli).not.toHaveBeenCalled();
});

it("压缩当轮的未提交回执失效，重启和清空后重新带入目录与全部适用记忆", async () => {
  await configure();
  await edit({ op: "add", text: "保留原始记录" });
  await send("初次");
  await edit({ op: "add", text: "必须标注单位" });
  expect(await send("模拟压缩")).toContain("新增 M002");
  await host.close();
  start();
  const after = await send("压缩重启后");
  expect(after).toContain("可委派角色目录");
  expect(after).toContain("M001 保留原始记录\nM002 必须标注单位");
  expect(await send("继续")).toBe("");
  await send("/clear");
  const cleared = await send("新上下文");
  expect(cleared).toContain("可委派角色目录");
  expect(cleared).toContain("M001 保留原始记录");
  expect(await send("继续")).toBe("");
});

it("提炼只采新完成主聊天，空闲合批；本机句子不进入子会话，清空仅保留已独立收藏项", async () => {
  await send("启用前的问答");
  await configure({ autoExtract: true, extractAddition: "关注单位" });
  await send("面积用公顷");
  await send("体积用升");
  await send("密码：不要发送到模型");
  await send("模拟失败");
  expect(cli).not.toHaveBeenCalled();
  cli.mockResolvedValueOnce([{ op: "add", text: "面积用公顷", ref: "1" }, { op: "add", text: "体积用升", ref: "2" }]);
  await extractNow();
  expect(cli).toHaveBeenCalledTimes(1);
  const task = cli.mock.calls[0]![0];
  expect(task.addition).toBe("关注单位");
  expect(task.turns.map((t: any) => t.user)).toEqual(["面积用公顷", "体积用升"]);
  await edit({ op: "star", id: "L001", starred: true });
  await edit({ op: "add", text: "共享规范" });
  const child = await host.call("createSession", { topicId, roleId: "general" }, root);
  const sub = await send("开始", child.sessionId);
  expect(sub).toContain("共享规范");
  expect(sub).not.toContain("公顷");
  const parallel = await host.call("createSession", { topicId, roleId: "core", parallel: true }, root);
  const independent = await send("副对话", parallel.sessionId);
  expect(independent).toContain("共享规范");
  expect(independent).not.toMatch(/公顷|体积用升/);
  expect(await send("接下来")).toContain("L002 体积用升");
  await send("/clear");
  const view = await read();
  expect(view.preview).toContain("面积用公顷");
  expect(JSON.stringify(view)).not.toContain("体积用升");
  expect(state().data.q.refs).toEqual([]);
});

it("主聊天连续空闲 90 秒即提炼，同课题的子会话和并行对话不影响计时", async () => {
  await configure({ autoExtract: true });
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  await send("按面积加权");
  vi.advanceTimersByTime(60_000);
  const child = await host.call("createSession", { topicId, roleId: "general" }, root);
  const parallel = await host.call("createSession", { topicId, roleId: "core", parallel: true }, root);
  await send("模拟等待", child.sessionId);
  await send("模拟等待", parallel.sessionId);
  expect(host.live.get(child.sessionId).active()).toBe(true);
  expect(host.live.get(parallel.sessionId).active()).toBe(true);
  vi.advanceTimersByTime(29_999);
  await drain();
  expect(cli).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  await drain();
  expect(cli).toHaveBeenCalledTimes(1);
  expect(cli.mock.calls[0]![0].turns).toMatchObject([{ user: "按面积加权" }]);
});

it("忙碌的主聊天只推迟自己，停止后重新计时，到点仍与另一个课题串行", async () => {
  await configure({ autoExtract: true });
  const other = { topicId: "top_other" };
  const otherRoot = join(dir, "other");
  await mkdir(otherRoot);
  host.memory.checkRoot = async (id: string) => id === topicId ? root : otherRoot;
  const bot = (await host.call("listBotSessions", other.topicId, otherRoot)).bot;
  const v = await host.call("readTopicMemory", other, otherRoot);
  await host.call("configureTopicMemory", {
    ...other, settingsVersion: v.settingsVersion, settings: { ...v.settings, enabled: true, autoExtract: true, provider: "claude" },
  }, otherRoot);
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  await send("本课题的待办");
  await send("模拟等待");
  const pending = host.live.get(home);
  expect(pending.active()).toBe(true);
  await host.call("sendMessage", {
    ...other, sessionId: bot.homeChatId, text: "另一个课题的待办", clientOperationId: randomUUID(),
  }, otherRoot);
  await drain();
  let release!: (changes: any[]) => void;
  cli.mockImplementationOnce(() => new Promise(done => { release = done; }));
  try {
    vi.advanceTimersByTime(90_000);
    await vi.waitFor(() => expect(cli).toHaveBeenCalledTimes(1));
    expect(cli.mock.calls[0]![0].turns).toMatchObject([{ user: "另一个课题的待办" }]);
    await host.call("stopTurn", { topicId, sessionId: home, turnId: pending.s.turnId }, root);
    expect(state().data.q.idleAt).toBe(Date.now() + 90_000);
    vi.advanceTimersByTime(90_000);
    host.memory.wake();
    await next();
    expect(cli).toHaveBeenCalledTimes(1);
  } finally {
    release?.([]);
    await drain();
  }
  await drain();
  expect(cli).toHaveBeenCalledTimes(2);
  expect(cli.mock.calls[1]![0].turns).toMatchObject([{ user: "本课题的待办" }]);
});

it("失败和命令轮次只重新计算空闲时间，不混入待提炼的问答", async () => {
  await configure({ autoExtract: true });
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  await send("仅这一轮参与提炼");
  for (const text of ["模拟失败", "/compact"]) {
    vi.advanceTimersByTime(60_000);
    await send(text);
    expect(state().data.q.idleAt).toBe(Date.now() + 90_000);
  }
  vi.advanceTimersByTime(89_999);
  await drain();
  expect(cli).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  await drain();
  expect(cli.mock.calls.map(([t]) => t.turns)).toMatchObject([[{ user: "仅这一轮参与提炼" }]]);
});

it("提炼启动前主聊天重新活跃，保留原待办且不记为后台失败", async () => {
  await configure({ autoExtract: true });
  await send("稍后处理");
  host.memory.checkRoot = vi.fn(async () => root).mockImplementationOnce(async () => {
    await send("模拟等待");
    return root;
  });
  await extractNow();
  expect(cli).not.toHaveBeenCalled();
  expect(state().data.q.refs).toHaveLength(1);
  expect(state().data.q.retry).toBeUndefined();
  expect(state().data.lastRunAt).toBeUndefined();
});

it("收藏不占额度，严格超过 160/200 才调度，补最近一次凌晨且无循环", () => {
  const config = { ...defaults, enabled: true, autoTidy: true, provider: "claude" };
  const at = (day: number, hour: number, min = 0) => +new Date(2026, 11, day, hour, min);
  const q: any = {};
  schedule(q, config, 160, "a", at(1, 3));
  expect(q.tidy).toBeUndefined();
  schedule(q, config, 161, "b", at(1, 12));
  schedule(q, config, 200, "c", at(2, 2, 59));
  expect(q.tidy).toBeUndefined();
  schedule(q, config, 200, "c", at(2, 3));
  expect(q.tidy).toBe("night");
  delete q.tidy;
  schedule(q, config, 200, "c", at(2, 4));
  expect(q.tidy).toBeUndefined();
  schedule(q, config, 161, "c", at(5, 12));
  expect(q.tidy).toBe("night");
  schedule(q, config, 160, "f", at(5, 12));
  expect(q.tidy).toBeUndefined();
  schedule(q, config, 201, "g", at(5, 12));
  expect(q.tidy).toBe("high");
  delete q.tidy;
  schedule(q, config, 201, "h", at(5, 12), true);
  schedule(q, config, 201, "h", at(5, 13));
  expect(q.tidy).toBeUndefined();
  schedule(q, config, 202, "i", at(5, 14));
  expect(q.tidy).toBe("high");
  schedule(q, { ...config, autoTidy: false }, 202, "i", at(5, 14));
  expect(q.tidy).toBeUndefined();
});

it("201 条普通记忆立即整理一次，所有收藏正常投递，手动整理独立于自动开关", async () => {
  const store = new MemoryStore({ dir, topicId, root });
  await store.apply({ version: (await store.read()).version, actor: "user",
    changes: Array.from({ length: 420 }, (_, i) => ({ op: "add", text: "记录" + i, starred: i >= 200 })) });
  await configure({ autoTidy: true, tidyAddition: "保留单位" });
  await drain();
  expect(cli).not.toHaveBeenCalled();
  const full = await send("第一轮");
  expect(full).toContain("M420 记录419");
  expect(full).toContain("M001 记录0");
  cli.mockResolvedValueOnce([{ op: "archive", id: "M001" }]);
  await edit({ op: "add", text: "超过 200" });
  await drain();
  expect(cli).toHaveBeenCalledTimes(1);
  expect(cli.mock.calls[0]![0].items).toHaveLength(201);
  expect(cli.mock.calls[0]![0].addition).toBe("保留单位");
  expect((await read()).items[0].archived).toBe(true);
  await configure({ autoTidy: false });
  await edit({ op: "tidy" });
  await drain();
  expect(cli).toHaveBeenCalledTimes(2);
  expect([...batches([{ manual: true }, { starred: true }, { archived: true }])]).toEqual([]);
});

it("整理期间聊天立即可用，抢先收藏或取消后，失效的模型结果不能写回", async () => {
  await configure();
  await edit({ op: "add", text: "不能被覆盖" });
  for (const change of [{ op: "star", id: "M001", starred: true }, { op: "cancel" }]) {
    let resolve!: (value: any[]) => void;
    cli.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
    await edit({ op: "tidy" });
    await vi.waitFor(() => expect(resolve).toBeTypeOf("function"));
    expect(await send("继续聊天")).toContain("不能被覆盖");
    await edit(change);
    resolve([{ op: "archive", id: "M001" }]);
    await drain();
    expect((await read()).items[0].archived).toBe(false);
    await edit({ op: "star", id: "M001", starred: false });
    await send("/clear");
  }
});

it("保存前校验设置版本与 CLI，后台重验登记，不接收前台提供的目录或来源", async () => {
  const view = await configure({ autoExtract: true });
  await expect(configure({ provider: "other" })).rejects.toThrow("CLI");
  await expect(configure({ warning: 10, immediate: 10 })).rejects.toThrow("递增");
  await expect(host.call("configureTopicMemory", { topicId, settingsVersion: "0", settings: view.settings }, root))
    .rejects.toThrow("已变更");
  const added = await edit({ op: "add", text: "课题决定", sessionId: "fake", scope: "local", source: "fake" });
  expect(added.items[0].scope).toBe("topic");
  expect(added.items[0].source).toBeUndefined();
  verifyRoot = join(dir, "moved");
  await edit({ op: "tidy" });
  await drain();
  expect(cli).not.toHaveBeenCalled();
  verifyRoot = root;
  await edit({ op: "cancel" });
  await send("只在本机");
  await configure({ autoExtract: false });
  await extractNow();
  expect(cli).not.toHaveBeenCalled();
});

it("真实 IPC 子进程限定登记目录，保存提示词后重启仍可读，登记失效不能读写", async () => {
  const { registerChat } = load("../desktop/lib/chat/ipc.cjs");
  const sender = { isDestroyed: () => false, mainFrame: {}, send: vi.fn() };
  const event = { sender, senderFrame: sender.mainFrame };
  const mark = join(root, ".dashbear", "topic-auth.json");
  await mkdir(join(root, ".dashbear"));
  await writeFile(mark, JSON.stringify({
    protocol: "dashbear-topic-auth/v1", topicId, workspaceRoot: root, status: "active",
    managedBy: "dashbear-research-kernel", nonce: "test", issuedAt: new Date().toISOString(),
  }));
  let handler!: Function;
  const onBackgroundChange = vi.fn();
  const connect = () => registerChat({
    app: { getPath: () => join(dir, "ipc") },
    ipcMain: { handle: (_channel: string, fn: Function) => { handler = fn; } },
  }, () => ({ webContents: sender }), async () => ({ id: topicId, status: "active", workspaceRoot: root }),
  { onBackgroundChange });
  let shutdown = connect();
  try {
    const input = { topicId, cwd: dir, root: dir };
    const original = await shutdown.readBackgroundAgent();
    expect(original.target).toEqual(inherit);
    await expect(handler({ ...event, senderFrame: {} }, "configureBackgroundAgent", original)).rejects.toThrow("入口");
    const agent = await handler(event, "configureBackgroundAgent", { version: original.version, target: globalAgent });
    expect(agent.target).toEqual(globalAgent);
    expect(await shutdown.readBackgroundAgent()).toEqual(agent);
    await handler(event, "configureBackgroundAgent", agent);
    await expect(handler(event, "configureBackgroundAgent", original)).rejects.toThrow("已变更");
    expect(onBackgroundChange.mock.calls).toEqual([[agent]]);
    const v = await handler(event, "readTopicMemory", input);
    expect(v.defaultTarget).toEqual(globalAgent);
    expect(v.settings).toMatchObject(inherit);
    await handler(event, "configureTopicMemory", {
      ...input, settingsVersion: v.settingsVersion,
      settings: { ...v.settings, enabled: true, tidyAddition: "合并保留对照组" },
    });
    const saved = await handler(event, "editTopicMemory", {
      ...input, version: v.version, change: { op: "add", text: "仅写入登记目录" },
    });
    const file = join(root, ".dashbear", "memory", "days", saved.items[0].day + ".md");
    expect(await readFile(file, "utf8")).toContain("仅写入登记目录");
    await shutdown();
    shutdown = connect();
    expect((await handler(event, "readTopicMemory", input)).settings.tidyAddition).toBe("合并保留对照组");
    await writeFile(mark, "{}");
    expect(await handler(event, "readBackgroundAgent")).toEqual(agent);
    for (const op of ["readTopicMemory", "configureTopicMemory", "editTopicMemory"])
      await expect(handler(event, op, input)).rejects.toThrow("登记");
  } finally {
    await shutdown();
  }
});

it("同一份失败任务只重试一次，自动提炼队列在重启后仍按原始轮次去重", async () => {
  await configure({ autoExtract: true });
  await send("请一直使用公顷");
  await host.close();
  start();
  await read();
  const failure = vi.fn();
  host.memory.onFailure = failure;
  cli.mockRejectedValueOnce(Error("mock")).mockRejectedValueOnce(Error("mock"));
  await extractNow();
  expect(failure.mock.calls).toEqual([[{ topicId, kind: "extract" }]]);
  failure.mockClear();
  expect(state().data.q.retry.at).toBeGreaterThan(Date.now());
  state().data.q.retry.at = 0;
  await extractNow();
  await extractNow();
  expect(cli).toHaveBeenCalledTimes(2);
  expect(state().data.q.refs).toHaveLength(0);
  expect((await read()).status.error).toContain("已停止重试");
  expect(failure.mock.calls).toEqual([[{ topicId, kind: "extract" }]]);
});

it("慢磁盘不会阻塞首轮，也不会把尚未到达的短句确认为已送达", async () => {
  await configure();
  await edit({ op: "add", text: "正在加载的规范" });
  const t = state();
  delete t.cache;
  let resume!: () => void;
  const original = t.store.read.bind(t.store);
  t.store.read = async () => {
    await new Promise<void>(resolve => { resume = resolve; });
    return original();
  };
  try {
    expect(await send("冷启动")).not.toContain("正在加载的规范");
    expect(host.j.messages({ sessionId: home }).some((m: any) => m.text?.includes("记忆仍在加载"))).toBe(true);
  } finally {
    resume?.();
    await t.refresh;
    t.store.read = original;
  }
  expect(await send("加载完成")).toContain("正在加载的规范");
  expect(await send("下一轮")).not.toContain("正在加载的规范");
});

it("预加载仅公开固定后台请求与按课题、插件限定的刷新事件", async () => {
  let api: any;
  const ipcRenderer = Object.assign(new EventEmitter(), { invoke: vi.fn() });
  const contextBridge = { exposeInMainWorld: (_name: string, value: any) => { api = value; } };
  runInNewContext(await readFile("desktop/preload.cjs", "utf8"), {
    require: () => ({ contextBridge, ipcRenderer }),
  });
  api.chat.readBackgroundAgent();
  api.chat.configureBackgroundAgent({ target: globalAgent, version: "0" });
  api.chat.readBackgroundHistory({ extra: true });
  expect(ipcRenderer.invoke.mock.calls).toEqual([
    ["chat:request", "readBackgroundAgent", undefined],
    ["chat:request", "configureBackgroundAgent", { target: globalAgent, version: "0" }],
    ["manager:background-history"],
  ]);
  const listener = vi.fn();
  const stop = api.onBackgroundRefresh(listener);
  const payload = { topicId, pluginId: "demo" };
  ipcRenderer.emit("manager:background-refresh", {}, { ...payload, private: true });
  stop();
  ipcRenderer.emit("manager:background-refresh", {}, payload);
  expect(listener.mock.calls).toEqual([[payload]]);
});

it("继承全局设置，提炼和整理各自覆盖与恢复，课题设置不反向修改默认值", async () => {
  const initial = await host.call("readBackgroundAgent");
  expect(initial.target).toEqual(inherit);
  await expect(configure({ ...inherit, autoExtract: true })).rejects.toThrow("CLI");
  for (const bad of [{ ...inherit, model: "orphan" }, { ...globalAgent, model: "--bad" }, { ...globalAgent, provider: "other" }])
    await expect(setBackground(bad)).rejects.toThrow();
  expect(await host.call("readBackgroundAgent")).toEqual(initial);
  await setBackground(globalAgent);
  await configure({ ...inherit, autoExtract: true });
  await edit({ op: "add", text: "待整理" });
  await send("默认提炼");
  await extractNow();
  await edit({ op: "tidy" });
  await drain();
  const local = { provider: "claude", model: "local", effort: "high" };
  await configure({ ...local, tidyTarget: inherit });
  await send("专用提炼");
  const replacement = { ...globalAgent, model: "route/b" };
  await setBackground(replacement);
  await extractNow();
  await edit({ op: "tidy" });
  await drain();
  await configure({ ...inherit, tidyTarget: local });
  await edit({ op: "tidy" });
  await drain();
  await configure({ ...inherit, tidyTarget: null });
  await edit({ op: "tidy" });
  await drain();
  expect(cli.mock.calls.map(([{ provider, model, effort }]) => ({ provider, model, effort })))
    .toEqual([globalAgent, globalAgent, local, replacement, local, replacement]);
  expect((await host.call("readBackgroundAgent")).target).toEqual(replacement);
  expect((await read()).settings).toMatchObject(inherit);
});

it("切换默认模型原子撤销提炼任务与旧候选，失败回滚，清空默认期间不积压问答", async () => {
  await setBackground(globalAgent);
  await configure({ ...inherit, autoExtract: true });
  await send("不能跨模型转交");
  const s = { role: "home", topicId, cwd: root, turnId: "old" };
  const candidate = host.memory.candidate(s, "old");
  const replacement = { ...globalAgent, model: "route/b" };
  host.j.db.exec("CREATE TRIGGER stop_save BEFORE INSERT ON topic_memory BEGIN SELECT RAISE(ABORT, 'test'); END");
  await expect(setBackground(replacement)).rejects.toThrow("test");
  expect(state().data.q.refs).toHaveLength(1);
  expect((await host.call("readBackgroundAgent")).target).toEqual(globalAgent);
  host.j.db.exec("DROP TRIGGER stop_save");
  await setBackground(replacement);
  host.memory.completed(s, candidate, { turnId: s.turnId, id: "old" });
  expect(state().data.q.refs).toEqual([]);
  await host.close();
  start();
  expect((await read()).defaultTarget).toEqual(replacement);
  await extractNow();
  expect(cli).not.toHaveBeenCalled();
  await setBackground(inherit);
  await send("全局已取消");
  expect(state().data.q.refs).toEqual([]);
  await setBackground(replacement);
  await send("恢复之后");
  await extractNow();
  expect(cli.mock.calls[0]![0].turns.map((t: any) => t.user)).toEqual(["恢复之后"]);
});

it("全局切换只清理继承该模型的队列，另一课题的专用模型与待办不变", async () => {
  await setBackground(globalAgent);
  await configure({ ...inherit, autoExtract: true });
  await send("继承模型的待办");
  const other = { topicId: "top_other" };
  const otherRoot = join(dir, "other");
  await mkdir(otherRoot);
  const bot = (await host.call("listBotSessions", other.topicId, otherRoot)).bot;
  const v = await host.call("readTopicMemory", other, otherRoot);
  const dedicated = { ...v.settings, enabled: true, autoExtract: true, provider: "claude" };
  const saved = await host.call("configureTopicMemory", {
    ...other, settings: dedicated, settingsVersion: v.settingsVersion,
  }, otherRoot);
  await host.call("sendMessage", {
    ...other, sessionId: bot.homeChatId, text: "独立模型的待办", clientOperationId: randomUUID(),
  }, otherRoot);
  await next();
  await setBackground(inherit);
  expect(state().data.q.refs).toEqual([]);
  const view = await host.call("readTopicMemory", other, otherRoot);
  expect(view.settingsVersion).toEqual(saved.settingsVersion);
  expect(view.settings).toEqual(dedicated);
  expect(view.status.pending).toBe(true);
  verifyRoot = otherRoot;
  host.memory.topics.get(other.topicId).data.q.idleAt = 0;
  await extractNow();
  expect(cli).toHaveBeenCalledTimes(1);
  expect(cli.mock.calls[0]![0]).toMatchObject({ provider: "claude", turns: [{ user: "独立模型的待办" }] });
});

it("继承模型切换时中断自动整理，旧提案无法写回或在重启后重新排队", async () => {
  await setBackground(globalAgent);
  await configure({ ...inherit, autoTidy: true, warning: 1, immediate: 2 });
  let resolve!: (value: any[]) => void;
  cli.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  for (const text of ["一", "二", "三"]) await edit({ op: "add", text });
  await vi.waitFor(() => expect(resolve).toBeTypeOf("function"));
  try {
    await setBackground({ ...globalAgent, model: "route/b" });
    expect(cli.mock.calls[0]![0].signal.aborted).toBe(true);
  } finally {
    resolve([{ op: "archive", id: "M001" }]);
    await drain();
  }
  await host.close();
  start();
  expect((await read()).items[0].archived).toBe(false);
  await drain();
  expect(cli).toHaveBeenCalledTimes(1);
  await edit({ op: "add", text: "新版本" });
  await drain();
  expect(cli.mock.calls[1]![0]).toMatchObject({ kind: "tidy", model: "route/b" });
});

it("旧设置默认共用，分开后跨重启按任务选模型，取消覆盖重新共用", async () => {
  const shared = { provider: "codex", model: "gpt-6.3-astra", effort: "ultra" };
  const tidyTarget = { provider: "dsh", model: '["deepseek-official","deepseek-v4-pro"]', effort: "max" };
  const settings = await configure({ ...shared, autoExtract: true, extractAddition: "提炼偏好", tidyAddition: "整理偏好" });
  expect(settings.providers.toSorted()).toEqual(["agy", "claude", "codex", "dsh", "mcode", "opencode"]);
  expect(settings.settings.tidyTarget).toBeUndefined();
  await edit({ op: "add", text: "共享记录" });
  await edit({ op: "tidy" });
  await drain();
  expect(cli.mock.calls.map(([t]) => t.kind)).toEqual(["tidy"]);
  expect(cli.mock.calls[0]![0]).toMatchObject({ ...shared, addition: "整理偏好" });
  await send("提炼应保留这条");
  await configure({ ...shared, tidyTarget });
  await host.close();
  start();
  expect((await read()).settings.tidyTarget).toEqual(tidyTarget);
  await extractNow();
  expect(cli.mock.calls[1]![0]).toMatchObject({ ...shared, kind: "extract", addition: "提炼偏好" });
  await edit({ op: "tidy" });
  await drain();
  expect(cli.mock.calls[2]![0]).toMatchObject({ ...tidyTarget, kind: "tidy", addition: "整理偏好", turns: [] });
  await configure({ ...shared, tidyTarget: null });
  await edit({ op: "tidy" });
  await drain();
  expect(cli.mock.calls[3]![0]).toMatchObject({ ...shared, kind: "tidy" });
});

it("单独开启整理时无需提炼模型，自动与手动走同一目标，拒绝非法路线", async () => {
  const tidyTarget = { provider: "agy", model: "gemini-4-neon", effort: "high" };
  const only = { provider: "", model: "", effort: "", autoExtract: false, autoTidy: true, warning: 1, immediate: 2 };
  for (const bad of [{ ...tidyTarget, provider: "other" }, { ...tidyTarget, model: "--flag" },
    { ...tidyTarget, effort: "bad\nvalue" }, { ...tidyTarget, provider: "dsh", model: '["x"]' }, {}])
    await expect(configure({ ...only, tidyTarget: bad })).rejects.toThrow();
  await expect(configure({ ...only, tidyTarget, autoExtract: true })).rejects.toThrow("CLI");
  await configure({ ...only, tidyTarget });
  for (const text of ["第一项", "第二项", "第三项"]) await edit({ op: "add", text });
  await drain();
  await edit({ op: "tidy" });
  await drain();
  expect(cli).toHaveBeenCalledTimes(2);
  for (const [task] of cli.mock.calls) expect(task).toMatchObject({ ...tidyTarget, kind: "tidy" });
});

it("更换提炼模型不转发原问答，另一条线路的失败退避不影响整理", async () => {
  const tidyTarget = { provider: "opencode", model: "test/agent", effort: "" };
  await configure({ provider: "mcode", model: "route/a", autoExtract: true, tidyTarget });
  await send("旧材料");
  await configure({ provider: "mcode", model: "route/b" });
  await extractNow();
  expect(cli).not.toHaveBeenCalled();
  await edit({ op: "add", text: "短句" });
  await send("新材料");
  cli.mockRejectedValueOnce(Error("private"));
  await extractNow();
  expect(cli.mock.calls[0]![0].turns.map((item: any) => item.user)).toEqual(["新材料"]);
  const retry = state().data.q.retry;
  expect(retry.at).toBeGreaterThan(Date.now());
  await edit({ op: "tidy" });
  await drain();
  expect(cli.mock.calls[1]![0]).toMatchObject({ ...tidyTarget, kind: "tidy" });
  expect(state().data.q.retry).toEqual(retry);
});

it("日文件损坏时聊天可用，修复后会补发，不能误确认或清掉旧回执", async () => {
  await configure();
  const { items } = await edit({ op: "add", text: "保持原文" });
  const file = join(root, ".dashbear", "memory", "days", items[0].day + ".md");
  const failure = vi.fn(), recovered = vi.fn();
  host.memory.onFailure = failure;
  host.memory.onRecovered = recovered;
  await writeFile(file, "损坏格式");
  await expect(read()).rejects.toThrow("记忆行");
  expect(await send("照常聊天")).not.toContain("保持原文");
  // 冷读限时 50ms。先让损坏的读取结束，避免把修复写入和旧读取混在一起。
  await state().refresh?.catch(() => {});
  await writeFile(file, "- [M001] 恢复记录\n");
  expect(failure.mock.calls).toEqual([[{ topicId, kind: "read" }]]);
  const first = await send("修复后继续");
  await state().refresh;
  const following = await send("读取完成");
  expect(recovered).toHaveBeenCalledWith({ topicId, kind: "read" });
  // 读取得快时首轮即带入，慢时下一轮补发。两种情况下都只应送达一次。
  expect([first, following].filter(text => text.includes("M001 恢复记录"))).toHaveLength(1);
  expect(await send("后续")).not.toContain("M001 恢复记录");
});
