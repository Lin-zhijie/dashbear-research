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
const { schedule, batches, extraction } = load("../desktop/lib/chat/memory-maintenance.cjs");
const { memoryInput, inputLimit } = load("../desktop/lib/chat/memory-prompts.cjs");
const { MemoryStore } = load("../desktop/lib/chat/memory-store.cjs");
const topicId = "top_memory_test";
let dir: string, root: string, home: string, host: any;
const calls: string[][] = [];
let verifyRoot: string;
const cli = vi.fn(async (_task: any): Promise<any[]> => []);
let delayed: (() => void) | undefined;

function start() {
  host = new Host(
    dir,
    undefined,
    (s: any, _: string, emit: Function) => {
      const adapter: any = {
        session: s,
        codex: true,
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
          if (text === "长任务")
            await new Promise<void>((done) => {
              delayed = done;
            });
          emit({ type: "text", delta: "已确认", phase: "final_answer" });
        },
        async close() {},
      };
      return adapter;
    },
    undefined,
    undefined,
    undefined,
    undefined,
    async () => verifyRoot,
  );
  host.memory.runCli = cli;
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "db-topic-memory-"));
  root = verifyRoot = join(dir, "topic");
  await mkdir(root);
  calls.length = 0;
  delayed = undefined;
  cli.mockReset().mockResolvedValue([]);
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
const setBackground = async (target: typeof globalAgent) =>
  host.call("configureBackgroundAgent", {
    version: (await host.call("readBackgroundAgent")).version,
    target,
  });
const edit = async (change: any, version?: string) =>
  host.call("editTopicMemory", { topicId, version: version ?? (await read()).version, change }, root);
const background = () => host.call("readBackgroundAgent");
async function configure(enabled = true) {
  let v = await background();
  if (!v.target.provider && enabled) v = await setBackground(globalAgent);
  return host.call("configureExperience", { enabled, version: v.experience.version, backgroundVersion: v.version });
}
async function send(text: string, sessionId = home) {
  await host.call("sendMessage", { topicId, sessionId, text, clientOperationId: randomUUID() }, root);
  await next();
  return calls.at(-1)?.join("\n") ?? "";
}
const state = () => host.memory.topics.get(topicId);
async function drain() {
  // 模型运行完成后，下一轮会通过 setImmediate 获取同一执行槽。
  await next();
  for (let i = 0; i < 25 && (host.memory.task || host.memory.soon); i++) {
    await next();
    await host.memory.task;
  }
  await next();
}

it("主聊天预热期间才开启增强，不阻塞发送，等待下一轮补发记忆", async () => {
  await configure();
  const session = { role: "home", topicId: "cold-topic", cwd: root };
  const adapter = {};
  const notice = vi.spyOn(host.j, "message").mockImplementation(() => undefined);
  try {
    host.memory.attach(session, adapter);
    host.memory.attach(session, adapter);
    expect(notice).toHaveBeenCalledOnce();
    expect(adapter).toMatchObject({ memoryWarning: true });
    expect(adapter).not.toHaveProperty("memoryDelivery");
  } finally {
    notice.mockRestore();
  }
});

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
  await drain();
  cli.mockClear();
  await configure(false);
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

it("提炼只采新完成主聊天，敏感问答不发送，子会话只读共享内容", async () => {
  await send("启用前的问答");
  await configure();
  cli.mockImplementation(async ({ turns: [turn] }) => [{ op: "add", text: turn.user, ref: turn.id }]);
  await send("面积用公顷");
  await send("体积用升");
  await send("密码：不要发送到模型");
  await send("模拟失败");
  await drain();
  expect(cli.mock.calls.map(([task]) => task.turns[0].user)).toEqual(["面积用公顷", "体积用升"]);
  cli.mockResolvedValue([]);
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

it("一轮一次，历史有界，来源不重复，旧建议不回放", async () => {
  await configure();
  for (let i = 0; i < 7; i++) await send("问题" + i);
  await drain();
  expect(cli).toHaveBeenCalledTimes(7);
  const tasks = cli.mock.calls.map(([task]) => task);
  expect(tasks.every((task) => task.kind === "enhance" && task.turns.length === 1 && task.history.length <= 2)).toBe(
    true,
  );
  expect(tasks.at(-1).history.map((p: any) => p.user)).toEqual(["问题4", "问题5"]);
  expect(new Set(tasks.map((t) => t.sessionKey)).size).toBe(1);
  expect(new Set(tasks.map((t) => t.turns[0].id)).size).toBe(7);
  await host.close();
  start();
  await send("新问题");
  await drain();
  expect(cli).toHaveBeenCalledTimes(8);
  expect(cli.mock.calls.at(-1)![0].history.map((x: any) => x.user)).toEqual(["问题5", "问题6"]);
});

it.each(["/clear", "换模型", "停用", "取消"])("%s 后不带入此前的问答", async (action) => {
  await configure();
  await send("不再提供");
  await drain();
  if (action === "/clear") await send(action);
  if (action === "换模型") await setBackground({ ...globalAgent, model: "next" });
  if (action === "停用") {
    await configure(false);
    await send("停用中");
    await configure();
  }
  if (action === "取消") await edit({ op: "cancel" });
  await send("新问题");
  await drain();
  expect(cli.mock.calls[1]![0]).toMatchObject({ history: [], turns: [{ user: "新问题" }] });
});

it("主聊天忙碌时只提炼已完成的问答，跨课题沿用全局开关但不混入历史", async () => {
  await configure();
  const other = { topicId: "top_other" };
  const otherRoot = join(dir, "other");
  await mkdir(otherRoot);
  host.memory.checkRoot = async (id: string) => (id === topicId ? root : otherRoot);
  const bot = (await host.call("listBotSessions", other.topicId, otherRoot)).bot;
  let release!: (changes: any[]) => void;
  cli.mockImplementationOnce(
    () =>
      new Promise((done) => {
        release = done;
      }),
  );
  try {
    await send("本课题的待办");
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    await send("模拟等待");
    const pending = host.live.get(home);
    expect(pending.active()).toBe(true);
    await host.call(
      "sendMessage",
      {
        ...other,
        sessionId: bot.homeChatId,
        text: "另一个课题的待办",
        clientOperationId: randomUUID(),
      },
      otherRoot,
    );
    await host.call("stopTurn", { topicId, sessionId: home, turnId: pending.s.turnId }, root);
    await next();
    expect(cli).toHaveBeenCalledTimes(1);
  } finally {
    release?.([]);
  }
  await drain();
  expect(cli).toHaveBeenCalledTimes(2);
  const [one, two] = cli.mock.calls.map(([task]) => task);
  expect(two).toMatchObject({ ...globalAgent, history: [], turns: [{ user: "另一个课题的待办" }] });
  expect(two.sessionKey).not.toBe(one.sessionKey);
});

it("每轮限制输入预算，按真实来源取问答，长文本不丢轮次", async () => {
  await configure();
  const questions = Array.from({ length: 6 }, (_, i) => i + "中文".repeat(20_000));
  for (const text of questions) await send(text);
  for (let i = 0; i < 6 && state().data.q.refs.length; i++) await drain();
  const tasks = cli.mock.calls.map(([task]) => task);
  expect(tasks.length).toBeGreaterThan(1);
  expect(tasks.flatMap((t) => t.turns.map((p: any) => p.user))).toEqual(questions);
  expect(tasks[1].history.map((p: any) => p.user)).toEqual(questions.slice(0, 1));
  expect(state().data.q.refs).toHaveLength(0);
});

it("按实际序列化大小处理超长回复和转义，保留用户原话并在裁剪前筛查敏感信息", async () => {
  await configure();
  vi.spyOn(host.memory, "wake").mockImplementation(() => {});
  await send("以后以米为单位");
  const q = state().data.q;
  const row = host.j.db.prepare("SELECT data FROM messages WHERE id=?").get(q.refs[0].answer);
  const update = (text: string) =>
    host.j.db
      .prepare("UPDATE messages SET data=? WHERE id=?")
      .run(JSON.stringify({ ...JSON.parse(row.data), text }), q.refs[0].answer);
  const part = '文🧭"\\\n'.repeat(30_000);
  update(part + "密码：绝不外发" + part);
  expect(extraction(host.j.db, topicId, q.refs).turns).toEqual([]);
  update("开始" + part + part + "结束");
  const addition = '"'.repeat(8000);
  const batch = extraction(host.j.db, topicId, q.refs, [], [], addition);
  expect(batch.turns[0].user).toBe("以后以米为单位");
  expect(batch.turns[0].assistant).toMatch(/^开始.*中间省略.*结束$/s);
  expect(batch.turns[0].assistant.isWellFormed()).toBe(true);
  expect(Buffer.byteLength(memoryInput({ kind: "extract", ...batch, addition }))).toBeLessThanOrEqual(inputLimit);
  update("已确认");
  const items = Array.from({ length: 450 }, (_, i) => ({
    id: "M" + i,
    text: "字".repeat(500),
    scope: "topic",
    starred: !i,
  }));
  const packed = extraction(host.j.db, topicId, q.refs, [], items, addition);
  expect(packed.items.length).toBeLessThan(items.length);
  expect(packed.items[0]).toBe(items[0]);
  expect(packed.items.at(-1)).toBe(items.at(-1));
  expect(Buffer.byteLength(memoryInput({ kind: "extract", ...packed, addition }))).toBeLessThanOrEqual(inputLimit);
});

it("收藏不占额度，严格超过 160/200 才调度，补最近一次凌晨且无循环", () => {
  const at = (day: number, hour: number, min = 0) => +new Date(2026, 11, day, hour, min);
  const q: any = {};
  schedule(q, 160, "a", at(1, 3));
  expect(q.tidy).toBeUndefined();
  schedule(q, 161, "b", at(1, 12));
  schedule(q, 200, "c", at(2, 2, 59));
  expect(q.tidy).toBeUndefined();
  schedule(q, 200, "c", at(2, 3));
  expect(q.tidy).toBe("night");
  delete q.tidy;
  schedule(q, 200, "c", at(2, 4));
  expect(q.tidy).toBeUndefined();
  schedule(q, 161, "c", at(5, 12));
  expect(q.tidy).toBe("night");
  schedule(q, 160, "f", at(5, 12));
  expect(q.tidy).toBeUndefined();
  schedule(q, 201, "g", at(5, 12));
  expect(q.tidy).toBe("high");
  delete q.tidy;
  schedule(q, 201, "h", at(5, 12), true);
  schedule(q, 201, "h", at(5, 13));
  expect(q.tidy).toBeUndefined();
  schedule(q, 202, "i", at(5, 14));
  expect(q.tidy).toBe("high");
});

it("201 条普通记忆立即整理一次，所有收藏正常投递，停用后不再排队", async () => {
  const store = new MemoryStore({ dir, topicId, root });
  await store.apply({
    version: (await store.read()).version,
    actor: "user",
    changes: Array.from({ length: 420 }, (_, i) => ({ op: "add", text: "记录" + i, starred: i >= 200 })),
  });
  await configure();
  await drain();
  expect(cli).not.toHaveBeenCalled();
  const full = await send("第一轮");
  expect(full).toContain("M420 记录419");
  expect(full).toContain("M001 记录0");
  await drain();
  cli.mockClear();
  cli.mockResolvedValueOnce([{ op: "archive", id: "M001" }]);
  await edit({ op: "add", text: "超过 200" });
  await drain();
  expect(cli).toHaveBeenCalledTimes(1);
  expect(cli.mock.calls[0]![0].items).toHaveLength(201);
  expect(cli.mock.calls[0]![0].kind).toBe("tidy");
  expect((await read()).items[0].archived).toBe(true);
  await configure(false);
  await edit({ op: "add", text: "不再自动整理" });
  await drain();
  expect(cli).toHaveBeenCalledTimes(1);
  expect([...batches([{ manual: true }, { starred: true }, { archived: true }])]).toEqual([]);
});

it.each(["star", "cancel", "disable", "route"])("整理期间聊天立即可用，%s 后结果不能写回", async (action) => {
  const store = new MemoryStore({ dir, topicId, root });
  await store.apply({
    version: (await store.read()).version,
    actor: "user",
    changes: Array.from({ length: 201 }, (_, i) => ({ op: "add", text: "约定" + i })),
  });
  await configure();
  const deferred = Promise.withResolvers<any[]>();
  cli.mockReturnValueOnce(deferred.promise);
  await read();
  try {
    await vi.waitFor(() => expect(cli).toHaveBeenCalledTimes(1));
    expect(await send("继续聊天")).toContain("约定0");
    if (action === "disable") await configure(false);
    else if (action === "route") await setBackground({ ...globalAgent, model: "new" });
    else await edit({ op: action, id: "M001", starred: true });
  } finally {
    deferred.resolve([{ op: "archive", id: "M001" }]);
  }
  await drain();
  expect((await read()).items[0].archived).toBe(false);
});

it("开关、后台 Agent 的版本独立，首次配置可原子开启，缺少目标不能启用", async () => {
  const v = await background();
  expect(v.experience.enabled).toBe(false);
  await expect(
    host.call("configureExperience", { version: v.experience.version, backgroundVersion: v.version, enabled: true }),
  ).rejects.toThrow("后台 Agent");
  await expect(setBackground({ ...globalAgent, provider: "other" })).rejects.toThrow("CLI");
  await expect(
    host.call("configureBackgroundAgent", {
      version: v.version,
      target: inherit,
      enableExperience: v.experience.version,
    }),
  ).rejects.toThrow("后台 Agent");
  expect(await background()).toEqual(v);
  const active = await host.call("configureBackgroundAgent", {
    version: v.version,
    target: { ...inherit, provider: "codex" },
    enableExperience: v.experience.version,
  });
  expect(active.experience.enabled).toBe(true);
  const inactive = await configure(false);
  expect(inactive.version).toBe(active.version);
  await expect(
    host.call("configureExperience", {
      enabled: true,
      version: active.experience.version,
      backgroundVersion: active.version,
    }),
  ).rejects.toThrow("已变更");
  await expect(
    host.call("configureExperience", {
      enabled: true,
      version: inactive.experience.version,
      backgroundVersion: v.version,
    }),
  ).rejects.toThrow("已变更");
  await configure();
  expect((await setBackground({ ...inherit, provider: "mcode" })).experience.enabled).toBe(true);
  expect((await setBackground(inherit)).experience.enabled).toBe(false);
});

it("每个后台 Agent 均可直接开启，更换模型不转投之前的消息", async () => {
  const initial = await background();
  expect(initial.providers).toEqual(expect.arrayContaining(["agy", "mcode"]));
  for (const provider of initial.providers) {
    const target = { ...inherit, provider, model: provider === "agy" ? "gemini-example" : "" };
    const saved = await setBackground(target);
    expect(saved.experience.enabled).toBe(false);
    const activated = await configure();
    expect(activated.target).toEqual(target);
    expect(activated.version).toBe(saved.version);
    await send("问题 " + provider);
    await drain();
    expect(cli.mock.calls.at(-1)![0]).toMatchObject({
      ...target, kind: "enhance", turns: [{ user: "问题 " + provider }], history: [],
    });
    await configure(false);
  }
  expect(cli).toHaveBeenCalledTimes(initial.providers.length);
});

it("首次设置 Antigravity 可一起开启，切到 MiniMax Code 后只发新问答", async () => {
  const v = await background();
  const result = await host.call("configureBackgroundAgent", {
    version: v.version,
    target: { ...inherit, provider: "agy" },
    enableExperience: v.experience.version,
  });
  expect(result.experience.enabled).toBe(true);
  await send("第一轮");
  await drain();
  const changed = await setBackground({ ...inherit, provider: "mcode" });
  expect(changed.experience.enabled).toBe(true);
  await send("第二轮");
  await drain();
  expect(cli.mock.calls[0]![0]).toMatchObject({ provider: "agy", turns: [{ user: "第一轮" }] });
  expect(cli.mock.calls[1]![0]).toMatchObject({ provider: "mcode", turns: [{ user: "第二轮" }], history: [] });
});

it("旧课题授权不扩大，清空边界和来源保留，旧的积压问答不会被转投", async () => {
  await setBackground(globalAgent);
  await edit({ op: "add", text: "保留这条" });
  host.j.db.exec("DROP TABLE chat_experience");
  host.j.db.prepare("INSERT OR REPLACE INTO topic_memory VALUES (?,?)").run(
    topicId,
    JSON.stringify({
      root,
      revision: "old",
      config: {
        ...globalAgent,
        enabled: true,
        autoExtract: true,
        autoTidy: true,
        model: "old",
        tidyTarget: globalAgent,
      },
      q: {
        refs: [{ user: "old" }],
        history: [{ user: "old" }],
        tidy: "high",
        inFlight: "night",
        floors: [{ session: home, row: 0 }],
      },
    }),
  );
  await host.close();
  start();
  expect((await background()).experience).toMatchObject({ enabled: false, migrated: true });
  expect(state().data.q).toMatchObject({ refs: [], history: [], floors: [{ session: home, row: 0 }] });
  expect(state().data.config).toBeUndefined();
  expect((await read()).items[0].text).toBe("保留这条");
  await send("升级后仍关闭");
  await drain();
  expect(cli).not.toHaveBeenCalled();
  await configure();
  await send("现在可以");
  await drain();
  expect(cli).toHaveBeenCalledTimes(1);
  expect(cli.mock.calls[0]![0]).toMatchObject({ ...globalAgent, history: [], turns: [{ user: "现在可以" }] });
});

it("只展示进入当前轮的建议，旧建议从不落盘", async () => {
  await configure();
  const receive = (host.memory.onSuggestion = vi.fn());
  const deferred = Promise.withResolvers<any[]>();
  cli.mockImplementationOnce(async (task) => {
    task.onSuggestion([{ kind: "advance", text: "请继续比较。" }]);
    return deferred.promise;
  });
  await send("确认使用毫米");
  try {
    await vi.waitFor(() =>
      expect(receive).toHaveBeenCalledWith(expect.objectContaining({
        sessionId: home, suggestions: [{ kind: "advance", text: "请继续比较。" }],
      })),
    );
    await send("换一个问题");
    cli.mock.calls[0]![0].onSuggestion([{ kind: "ask", text: "迟到建议" }]);
    expect(receive.mock.calls.at(-1)![0].suggestions).toEqual([]);
  } finally {
    deferred.resolve([{ op: "add", text: "长度单位为毫米", ref: cli.mock.calls[0]?.[0].turns[0].id }]);
  }
  await drain();
  expect((await read()).items[0].text).toBe("长度单位为毫米");
  expect(JSON.stringify(host.j.messages({ sessionId: home }))).not.toContain("请继续比较");
});

it.each(["关闭", "清空", "更换"])("%s 后禁止迟到的建议与记忆写入", async (action) => {
  await configure();
  const got = (host.memory.onSuggestion = vi.fn());
  const gate = Promise.withResolvers<any[]>();
  cli.mockReturnValueOnce(gate.promise);
  await send("这一轮不要落盘");
  try {
    await vi.waitFor(() => expect(cli).toHaveBeenCalledTimes(1));
    if (action === "关闭") await configure(false);
    if (action === "清空") await send("/clear");
    if (action === "更换") await setBackground({ ...globalAgent, model: "changed" });
    const task = cli.mock.calls[0]![0];
    expect(task.signal.aborted).toBe(true);
    task.onSuggestion([{ kind: "verify", text: "不应显示" }]);
  } finally {
    gate.resolve([{ op: "add", text: "旧结果", ref: cli.mock.calls[0]?.[0].turns[0].id }]);
  }
  await drain();
  expect((await read()).items).toEqual([]);
  expect(got.mock.calls.every(([x]) => x.suggestions.length === 0)).toBe(true);
});

it("只有本轮能补读建议，空结果和请求失败时提供本地核验，明确撤回不重现", async () => {
  await configure();
  const scope = { topicId, sessionId: home };
  const latest = () => host.call("readSuggestions", scope, root);
  await send("看看第一组数据");
  await drain();
  const first = await latest();
  expect(first.suggestions).toMatchObject([{ kind: "verify" }]);
  await expect(host.call("readSuggestions", scope, dir)).rejects.toThrow(/所属会话/);
  await expect(host.call("readSuggestions", { ...scope, topicId: "another" }, root)).rejects.toThrow();
  cli.mockRejectedValueOnce(Error("temporary"));
  await send("看看第二组数据");
  await drain();
  const next = await latest();
  expect(next.turnId).not.toBe(first.turnId);
  expect(next.suggestions).toHaveLength(1);
  cli.mockImplementationOnce(async task => {
    task.onSuggestion([{ kind: "advance", text: "整理第三组" }]);
    task.onSuggestion([]);
    throw Error("不一致");
  });
  await send("看看第三组数据");
  await drain();
  expect(await latest()).toBeNull();
  await send("看看第四组数据");
  await drain();
  expect(await latest()).toBeTruthy();
  await configure(false);
  expect(await latest()).toBeNull();
  expect(cli).toHaveBeenCalledTimes(4);
});

it("失败只补提一次，正常新问题无需等退避，重启不补旧建议", async () => {
  await configure();
  cli.mockRejectedValueOnce(Error("temporary"));
  await send("临时失败");
  await drain();
  expect(state().data.q.refs[0].retryAt).toBeGreaterThan(Date.now());
  await send("正常发言");
  await drain();
  expect(cli.mock.calls[1]![0].turns[0].user).toBe("正常发言");
  await host.close();
  start();
  state().data.q.refs[0].retryAt = Date.now() - 1;
  cli.mockRejectedValueOnce(Error("failed twice"));
  await read();
  await drain();
  expect(cli).toHaveBeenCalledTimes(3);
  expect(cli.mock.calls[2]![0].onSuggestion).toBeUndefined();
  expect(state().data.q.refs).toEqual([]);
});

it("写入前核对登记，不接收前台伪造的路径或来源", async () => {
  await configure();
  const added = await edit({ op: "add", text: "课题决定", sessionId: "fake", scope: "local", source: "fake" });
  expect(added.items[0].scope).toBe("topic");
  expect(added.items[0].source).toBeUndefined();
  verifyRoot = join(dir, "moved");
  await send("登记已经变化");
  await drain();
  expect(cli).not.toHaveBeenCalled();
});

it("真实 IPC 子进程限定登记目录，开启增强后重启仍可读，登记失效不能读写", async () => {
  const { registerChat } = load("../desktop/lib/chat/ipc.cjs");
  const sender = { isDestroyed: () => false, mainFrame: {}, send: vi.fn() };
  const event = { sender, senderFrame: sender.mainFrame };
  const mark = join(root, ".dashbear", "topic-auth.json");
  await mkdir(join(root, ".dashbear"));
  await writeFile(
    mark,
    JSON.stringify({
      protocol: "dashbear-topic-auth/v1",
      topicId,
      workspaceRoot: root,
      status: "active",
      managedBy: "dashbear-research-kernel",
      nonce: "test",
      issuedAt: new Date().toISOString(),
    }),
  );
  let handler!: Function;
  const onBackgroundChange = vi.fn();
  const connect = () =>
    registerChat(
      {
        app: { getPath: () => join(dir, "ipc") },
        ipcMain: {
          handle: (_channel: string, fn: Function) => {
            handler = fn;
          },
        },
      },
      () => ({ webContents: sender }),
      async () => ({ id: topicId, status: "active", workspaceRoot: root }),
      { onBackgroundChange },
    );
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
    expect(v.enabled).toBe(false);
    await expect(handler(event, "configureTopicMemory", input)).rejects.toThrow("入口");
    const active = await handler(event, "configureExperience", {
      enabled: true,
      version: agent.experience.version,
      backgroundVersion: agent.version,
    });
    expect(onBackgroundChange).toHaveBeenCalledTimes(1);
    const saved = await handler(event, "editTopicMemory", {
      ...input,
      version: v.version,
      change: { op: "add", text: "仅写入登记目录" },
    });
    const file = join(root, ".dashbear", "memory", "days", saved.items[0].day + ".md");
    expect(await readFile(file, "utf8")).toContain("仅写入登记目录");
    await shutdown();
    shutdown = connect();
    expect((await handler(event, "readTopicMemory", input)).enabled).toBe(true);
    await writeFile(mark, "{}");
    expect(await handler(event, "readBackgroundAgent")).toEqual(active);
    for (const op of ["readTopicMemory", "editTopicMemory"])
      await expect(handler(event, op, input)).rejects.toThrow("登记");
  } finally {
    await shutdown();
  }
});

it("慢磁盘不会阻塞首轮，也不会把尚未到达的短句确认为已送达", async () => {
  await configure();
  await edit({ op: "add", text: "正在加载的规范" });
  const t = state();
  delete t.cache;
  let resume!: () => void;
  const original = t.store.read.bind(t.store);
  t.store.read = async () => {
    await new Promise<void>((resolve) => {
      resume = resolve;
    });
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
  const contextBridge = {
    exposeInMainWorld: (_name: string, value: any) => {
      api = value;
    },
  };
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
  expect(api.chat.configureTopicMemory).toBeUndefined();
  const suggest = vi.fn();
  const unsubscribe = api.chat.onSuggestion(suggest);
  const suggestions = [
    { kind: "advance", text: "请继续比较。" },
    { kind: "ask", text: "哪个参数最关键？" },
    { kind: "verify", text: "请用原始样本复核。" },
  ];
  const candidate = { sessionId: home, turnId: "1", suggestions };
  ipcRenderer.emit("chat:suggestion", {}, {
    ...candidate, extra: true, suggestions: suggestions.map(item => ({ ...item, extra: true })),
  });
  ipcRenderer.emit("chat:offline");
  unsubscribe();
  ipcRenderer.emit("chat:suggestion", {}, candidate);
  expect(suggest.mock.calls).toEqual([[candidate], [{ sessionId: "", turnId: "", suggestions: [] }]]);
  const listener = vi.fn();
  const stop = api.onBackgroundRefresh(listener);
  const payload = { topicId, pluginId: "demo" };
  ipcRenderer.emit("manager:background-refresh", {}, { ...payload, private: true });
  stop();
  ipcRenderer.emit("manager:background-refresh", {}, payload);
  expect(listener.mock.calls).toEqual([[payload]]);
});

it("连接主聊天期间切换提炼模型，旧问题不能交给新模型或用作背景", async () => {
  await configure();
  await send("已经处理");
  await drain();
  const adapter = host.live.get(home).adapter;
  vi.spyOn(adapter, "prepare").mockImplementationOnce(async () => {
    await setBackground({ ...globalAgent, model: "new" });
  });
  await send("发送时仍属旧设置");
  await send("新设置下发送");
  await drain();
  expect(cli.mock.calls[1]![0]).toMatchObject({ history: [], turns: [{ user: "新设置下发送" }] });
});

it("切换默认模型原子撤销提炼任务与旧候选，失败回滚，清空默认期间不积压问答", async () => {
  await setBackground(globalAgent);
  await configure();
  vi.spyOn(host.memory, "wake").mockImplementation(() => {});
  await send("不能跨模型转交");
  const s = { role: "home", topicId, cwd: root, turnId: "old" };
  const candidate = { user: "old", revision: host.memory.candidateRevision(s, "旧问答") };
  expect(candidate.revision).toBeDefined();
  const replacement = { ...globalAgent, model: "route/b" };
  host.j.db.exec("CREATE TRIGGER stop_save BEFORE INSERT ON topic_memory BEGIN SELECT RAISE(ABORT, 'test'); END");
  await expect(setBackground(replacement)).rejects.toThrow("test");
  expect(state().data.q.refs).toHaveLength(1);
  expect((await host.call("readBackgroundAgent")).target).toEqual(globalAgent);
  host.j.db.exec("DROP TRIGGER stop_save");
  await setBackground(replacement);
  host.memory.completed(s, candidate, { turnId: s.turnId, id: "old", text: "旧回答" });
  expect(state().data.q.refs).toEqual([]);
  await host.close();
  start();
  expect((await background()).target).toEqual(replacement);
  await drain();
  expect(cli).not.toHaveBeenCalled();
  await setBackground(inherit);
  await send("全局已取消");
  expect(state().data.q.refs).toEqual([]);
  await setBackground(replacement);
  await configure();
  await send("恢复之后");
  await drain();
  expect(cli.mock.calls[0]![0].turns.map((t: any) => t.user)).toEqual(["恢复之后"]);
});

it("日文件损坏时聊天可用，修复后会补发，不能误确认或清掉旧回执", async () => {
  await configure();
  const { items } = await edit({ op: "add", text: "保持原文" });
  const file = join(root, ".dashbear", "memory", "days", items[0].day + ".md");
  const failure = vi.fn(),
    recovered = vi.fn();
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
  expect([first, following].filter((text) => text.includes("M001 恢复记录"))).toHaveLength(1);
  expect(await send("后续")).not.toContain("M001 恢复记录");
});

it("客户端不可用不堆积问答，恢复后只处理新的有效轮次", async () => {
  await configure();
  cli.mockRejectedValueOnce(Object.assign(new Error("offline"), { unavailable: true }));
  await send("不可用期间");
  await drain();
  expect(state().data.q.refs).toEqual([]);
  await send("再次可用");
  await drain();
  expect(cli.mock.calls[1]![0]).toMatchObject({ history: [], turns: [{ user: "再次可用" }] });
});

it("一个课题停用当前任务不撤销其他课题的候选", async () => {
  await configure();
  const receive = (host.memory.onSuggestion = vi.fn());
  const other = "another";
  host.memory.latest.set("s2", { topic: other });
  await send("试验");
  await drain();
  await edit({ op: "cancel" });
  expect(receive).toHaveBeenCalledWith({ sessionId: home, turnId: "", suggestions: [] });
  expect(host.memory.latest.get("s2")).toEqual({ topic: other });
});
