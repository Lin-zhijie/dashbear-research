// 以真实 SQLite、伪协议端和可控审批模拟用户切换页面与进程重连，避免测试发送付费提示词。
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ChatFrame, ChatSession } from "../desktop/renderer-src/chat-types.js";
const load = createRequire(import.meta.url);
const { Host } = load("../desktop/lib/chat/host.cjs");
const { RpcAdapter } = load("../desktop/lib/chat/rpc-adapter.cjs");
const { ClaudeAdapter } = load("../desktop/lib/chat/claude.cjs");
let dir: string, host: any, home: ChatSession;
const frames: ChatFrame[] = [],
  received: any[] = [];
const factory = vi.fn((s: any, _dir: string, emit: Function, ask: Function) => ({
  async send(text: string, files: any[]) {
    received.push({ text, files, nativeId: s.nativeId });
    emit({ type: "native", id: "original" });
    emit({ type: "text", delta: "答" });
    emit({ type: "text", delta: "案" });
    emit({ type: "thinking", delta: "绝不写入" });
    emit({ type: "tool", id: "run", name: "读取" });
    emit({ type: "tool", id: "run", status: "completed", detail: "token=secret" });
    emit({ type: "usage", used: 40, limit: 80 });
    received.push(
      await ask({ id: 7, kind: "approval", title: "继续？", options: [{ id: "yes", label: "允许" }] }),
    );
  },
  discover: async () => ({ models: [{ id: "m", label: "M", efforts: ["high"] }], commands: [] }),
  close: vi.fn(),
  cancel: vi.fn(),
}));
function open() {
  return new Host(dir, (f: ChatFrame) => frames.push(f), factory);
}
beforeEach(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), "chat-test-"));
  frames.length = received.length = 0;
  factory.mockClear();
  host = open();
  home = (await host.call("listBotSessions", "a", dir)).sessions[0];
});
afterEach(async () => {
  await host.close();
  rmSync(dir, { recursive: true, force: true });
});
const send = () => host.call("sendMessage", { ...home, text: "test", clientOperationId: "msg" });
const snap = () => host.call("getSnapshot", home);
it("惰性唯一主聊、独立子会话、跨题隔离与恢复", async () => {
  expect(factory).not.toHaveBeenCalled();
  const s = await host.call("createSession", {
    topicId: "a",
    title: "分析",
    provider: "dsh",
    parentSessionId: home.sessionId,
    linkedRunId: "run_1",
  });
  await host.call("selectSession", s);
  await host.call("renameSession", { ...s, title: "新标题" });
  await host.call("archiveSession", s);
  await host.close();
  host = open();
  const { bot, sessions } = await host.call("listBotSessions", "a", dir);
  expect(bot.homeChatId).toBe(home.sessionId);
  expect(bot.selectedSessionId).toBe(home.sessionId);
  expect(sessions[1]).toMatchObject({
    role: "subchat",
    archived: true,
    title: "新标题",
    linkedRunId: "run_1",
  });
  expect((await host.call("restoreSession", s)).archived).toBe(false);
  await host.call("listBotSessions", "b", dir);
  await expect(host.call("getSnapshot", { ...s, topicId: "b" })).rejects.toThrow();
  await expect(host.call("archiveSession", home)).rejects.toThrow();
});
it("切换子会话保留活请求，拒绝串答和重复回答，合并流与工具", async () => {
  const result = await send();
  expect(await send()).toEqual(result);
  const child = await host.call("createSession", { topicId: "a" });
  await host.call("selectSession", child);
  const snapshot = await snap(),
    requestId = snapshot.messages.at(-1).request.requestId;
  expect(snapshot.session.status).toBe("needs_you");
  expect(snapshot.usage.ratio).toBe(0.5);
  expect(snapshot.messages.find((m: any) => m.tool)?.tool.durationMs).toBeGreaterThanOrEqual(0);
  expect(snapshot.messages[1].text).toBe("答案");
  expect(JSON.stringify(snapshot)).not.toMatch(/绝不写入|secret/);
  const input = { requestId, optionId: "yes" };
  await expect(host.call("respond", { ...child, ...input })).rejects.toThrow();
  await expect(host.call("respond", { ...home, requestId, optionId: "other" })).rejects.toThrow();
  await host.call("selectSession", home);
  await host.call("respond", { ...home, ...input });
  await expect(host.call("respond", { ...home, ...input })).rejects.toThrow();
  expect(received).toHaveLength(2);
  expect((await snap()).session.status).toBe("idle");
  const own = frames.filter((f) => f.sessionId === home.sessionId);
  expect(own.map((f) => f.seq)).toEqual(own.map((_, i) => i + 1));
  expect(own.map((f) => f.type)).toEqual(expect.arrayContaining(["appended", "replacement", "updated"]));
});
it("停机使审批失效并保留草稿，重启后只按原生 ID 续聊", async () => {
  await send();
  const requestId = (await snap()).messages.at(-1).request.requestId;
  await host.call("saveDraft", { ...home, text: "草稿", attachmentIds: [] });
  await host.close();
  host = open();
  expect((await snap()).draft.text).toBe("草稿");
  expect(JSON.stringify(await snap())).toContain("expired");
  await expect(host.call("respond", { ...home, requestId, optionId: "yes" })).rejects.toThrow();
  expect(received.length).toBe(1);
  const turn = await host.call("sendMessage", { ...home, text: "下一轮", clientOperationId: "next" });
  expect(received.at(-1).nativeId).toBe("original");
  await expect(host.call("stopTurn", { ...home, turnId: "old" })).rejects.toThrow();
  await host.call("stopTurn", { ...home, turnId: turn.turnId });
});
it("附件不接受路径，已引用图片可重读，不能被另一会话访问", async () => {
  const data = { ...home, mime: "image/png", bytes: new Uint8Array([1, 2, 3]) };
  await expect(host.call("uploadAttachment", { ...data, name: "../private" })).rejects.toThrow();
  const { id } = await host.call("uploadAttachment", { ...data, name: "中文.png" });
  await host.call("saveDraft", { ...home, text: "", attachmentIds: [id] });
  const sha256 = createHash("sha256").update(data.bytes).digest("hex");
  expect((await snap()).draft.files).toEqual([{ id, name: "中文.png", mime: "image/png", size: 3, sha256 }]);
  await host.call("sendMessage", { ...home, text: "", attachmentIds: [id], clientOperationId: "pic" });
  expect((await snap()).draft).toEqual({ text: "", attachmentIds: [] });
  expect(received[0].files[0].data).toBe("AQID");
  await expect(host.call("removeAttachment", { ...home, id })).rejects.toThrow();
  const s = await host.call("createSession", { topicId: "a" });
  await expect(host.call("readAttachment", { ...s, id })).rejects.toThrow();
  expect([...(await host.call("readAttachment", { ...home, id }))]).toEqual([1, 2, 3]);
});
it("附件按首次上传的原始字节核对，同名跨课题、预览后等长替换与重开均不可绕过", async () => {
  const original = Buffer.from("摘要甲，中文与换行\n<h1>只读文本</h1>\n");
  const changed = Buffer.from("摘要乙，中文与换行\n<h1>只读文本</h1>\n");
  expect(original.length).toBe(changed.length);
  const other = (await host.call("listBotSessions", "b", dir)).sessions[0];
  const file = await host.call("uploadAttachment", {
    ...home,
    name: "同名.txt",
    mime: "text/plain",
    bytes: original,
  });
  const second = await host.call("uploadAttachment", {
    ...other,
    name: file.name,
    mime: file.mime,
    bytes: changed,
  });
  const j = host.j,
    session = j.session(home);
  j.message(session, { type: "user", text: "核对", attachments: [j.file(session, file.id, "claim")] });
  const stored = (await snap()).messages.at(-1).attachments[0];
  expect(stored.sha256).toBe(createHash("sha256").update(original).digest("hex"));
  const input = { ...home, id: file.id, expectedSha256: stored.sha256 };
  const first = await host.call("readAttachment", input);
  expect(Buffer.from(first)).toEqual(original);
  await expect(host.call("readAttachment", { ...other, id: file.id })).rejects.toThrow("不属于");
  await expect(host.call("readAttachment", { ...home, id: second.id })).rejects.toThrow("不属于");
  await expect(host.call("readAttachment", { ...input, topicId: "b" })).rejects.toThrow("不匹配");
  await expect(host.call("readAttachment", { ...input, expectedSha256: second.sha256 })).rejects.toThrow(
    "校验失败",
  );
  writeFileSync(path.join(j.files, file.id), changed);
  expect(Buffer.from(first)).toEqual(original);
  await expect(host.call("readAttachment", input)).rejects.toThrow("校验失败");
  await expect(host.call("readAttachment", { ...home, id: file.id })).rejects.toThrow("校验失败");
  await host.close();
  host = open();
  await expect(host.call("readAttachment", input)).rejects.toThrow("校验失败");
  expect((await snap()).messages.at(-1).attachments[0]).toEqual(stored);
  expect(Buffer.from(await host.call("readAttachment", { ...other, id: second.id }))).toEqual(changed);
});

it("无原始摘要的旧附件提示未验证，不能用当前副本或调用方摘要补签", async () => {
  const bytes = Buffer.from("旧附件");
  const f = await host.call("uploadAttachment", { ...home, name: "旧.txt", mime: "text/plain", bytes });
  const { sha256, ...legacy } = f;
  const row = JSON.stringify(legacy);
  const j = host.j;
  j.db.prepare("UPDATE files SET data=?, claimed=1 WHERE id=?").run(row, f.id);
  j.message(j.session(home), { type: "user", text: "历史", attachments: [legacy] });
  await host.close();
  host = open();
  for (const expectedSha256 of [null, undefined, sha256])
    await expect(host.call("readAttachment", { ...home, id: f.id, expectedSha256 })).rejects.toThrow(
      "未验证",
    );
  expect(host.j.db.prepare("SELECT data FROM files WHERE id=?").get(f.id).data).toBe(row);
  expect((await snap()).messages.at(-1).attachments).toEqual([legacy]);
});
it("模型校验失败保留旧值，内置命令不误发模型", async () => {
  await host.call("setOption", { ...home, model: "m", effort: "high" });
  await expect(host.call("setOption", { ...home, model: "m", effort: "unknown" })).rejects.toThrow();
  expect((await snap()).session.effort).toBe("high");
  for (const text of ["/new", "/clear", "/help", "/model", "/effort", "/context"])
    expect((await host.call("sendMessage", { ...home, text, clientOperationId: text })).action).toBe(text);
  expect(received).toHaveLength(0);
});
it.each(["agy", "dsh", "opencode"])("%s 握手、方言选项、原生恢复、问答与异常", async (provider) => {
  const events: any[] = [],
    calls: any[] = [];
  const cfg = [
    { id: "model", currentValue: "m", options: [{ value: "m" }] },
    { id: "reasoning_effort", options: [{ value: "" }, { value: "high" }] },
  ];
  const rpc = {
    call: async (method: string, p: any) => {
      calls.push({ method, p });
      if (method === "initialize")
        return {
          agentCapabilities: { sessionCapabilities: { resume: {} }, promptCapabilities: { image: true } },
        };
      if (method === "session/resume") return { configOptions: cfg };
      if (method === "session/prompt") throw Error("offline");
      throw Error(method);
    },
    close: vi.fn(),
  };
  const a = new RpcAdapter(
    { provider, nativeId: "n", cwd: dir },
    dir,
    (e: any) => events.push(e),
    async () => ({ optionId: "a", answers: { field: ["yes"] } }),
    (spec: any) => {
      expect(spec.args).toEqual(provider === "dsh"
        ? ["--profile", "acp", "--patch", expect.stringContaining("chat.patch.json")]
        : ["acp", provider === "agy" ? "--include-default-customizations=false" : "--pure"]);
      return rpc;
    },
    async () => ({ env: {} }),
  );
  await a.start();
  expect(a.catalog.models[0].efforts).toEqual(["", "high"]);
  a.active = {};
  for (const update of [
    { sessionUpdate: "agent_message_chunk", content: { text: "text" } },
    { sessionUpdate: "usage_update", used: 1, size: 2 },
  ]) {
    a.frame({ method: "session/update", params: { sessionId: "n", update } });
  }
  expect(events.map((e) => e.type)).toEqual(["native", "text", "usage"]);
  expect(
    await a.request("session/request_permission", { options: [{ optionId: "a", name: "yes" }] }, 5),
  ).toEqual({ outcome: { outcome: "selected", optionId: "a" } });
  expect(
    (
      await a.request(
        "elicitation/create",
        { requestedSchema: { properties: { field: { type: "string" } } } },
        6,
      )
    ).content.field,
  ).toBe("yes");
  await expect(a.send("go", [{ image: true, data: "AQID" }])).rejects.toThrow("offline");
  expect(calls.at(-1).p.prompt[1].type).toBe("image");
  await a.close();
});
it("preload 先接收再取快照，跨页和过期增量不污染当前订阅", async () => {
  let bridge: any, resolve!: Function;
  const ipc = Object.assign(new EventEmitter(), {
    invoke: () =>
      new Promise((r) => {
        resolve = r;
      }),
  });
  const contextBridge = {
    exposeInMainWorld: (_: string, api: any) => {
      bridge = api.chat;
    },
  };
  runInNewContext(readFileSync("desktop/preload.cjs", "utf8"), {
    require: () => ({ contextBridge, ipcRenderer: ipc }),
  });
  const stream: ChatFrame[] = [];
  const stop = bridge.subscribe(home, (frame: ChatFrame) => stream.push(frame));
  const emit = (seq: number, topicId = "a") =>
    ipc.emit("chat:frame", {}, { ...home, topicId, seq, type: "updated" });
  emit(1);
  emit(2);
  emit(3, "b");
  resolve({ session: { ...home, seq: 1 } });
  await new Promise((r) => setImmediate(r));
  emit(2);
  emit(3);
  stop();
  emit(4);
  expect(stream.map((f) => f.seq)).toEqual([1, 2, 3]);
  expect(stream[0]!.type).toBe("snapshot");
  const offline = vi.fn();
  const dispose = bridge.onSessionChanged(vi.fn(), offline);
  ipc.emit("chat:offline", {});
  dispose();
  ipc.emit("chat:offline", {});
  expect(offline).toHaveBeenCalledTimes(1);
  expect(ipc.listenerCount("chat:offline")).toBe(0);
  expect(ipc.listenerCount("chat:frame")).toBe(0);
});
it("意外退出后 journal 将旧审批记为失效，不重投旧消息", async () => {
  const { Journal } = load("../desktop/lib/chat/journal.cjs");
  const j = new Journal(path.join(dir, "other"), () => {});
  const s = j.create("a", dir, "chat", { provider: "codex" });
  s.status = "needs_you";
  j.message(s, { type: "request", text: "test", request: { requestId: "x", state: "pending" } });
  j.db.close();
  const restored = new Journal(path.join(dir, "other"), () => {});
  const snap = restored.snapshot(restored.session(s));
  expect(snap.session.status).toBe("idle");
  expect(snap.messages[0].request.state).toBe("expired");
  restored.db.close();
});
it("Codex 续聊拒收其他线程，保留本轮用量和错误", async () => {
  const events: any[] = [],
    rpc = {
      notify: vi.fn(),
      close: vi.fn(),
      call: vi.fn(async (method: string) =>
        method === "thread/resume" ? { thread: { id: "n", cwd: dir } } : {},
      ),
    };
  const a = new RpcAdapter(
    { provider: "codex", cwd: dir, nativeId: "n" },
    dir,
    (e: any) => events.push(e),
    async () => ({ optionId: "decline" }),
    () => rpc,
    async () => ({ args: [] }),
  );
  await a.start();
  const sent = a.send("go", []);
  a.frame({ method: "item/agentMessage/delta", params: { threadId: "other", delta: "wrong" } });
  a.frame({
    method: "thread/tokenUsage/updated",
    params: {
      threadId: "n",
      tokenUsage: { last: { totalTokens: 20 }, total: { totalTokens: 90 }, modelContextWindow: 50 },
    },
  });
  expect(events.at(-1).used).toBe(20);
  expect(events).toHaveLength(2);
  expect(await a.request("item/fileChange/requestApproval", {}, 8)).toEqual({ decision: "decline" });
  a.frame({
    method: "turn/completed",
    params: { threadId: "n", turn: { status: "failed", error: { message: "error" } } },
  });
  await expect(sent).rejects.toThrow("error");
  await a.close();
});
it("Claude 分块、工具、失败和错误恢复身份", () => {
  const events: any[] = [],
    a = new ClaudeAdapter({ nativeId: "n" }, dir, (e: any) => events.push(e), vi.fn());
  a.active = { reject: vi.fn() };
  expect(() => a.frame({ session_id: "other" })).toThrow();
  a.frame({ type: "stream_event", session_id: "n", event: { delta: { type: "text_delta", text: "hello" } } });
  a.frame({
    type: "assistant",
    message: {
      model: "m",
      usage: { input_tokens: 7, cache_read_input_tokens: 8 },
      content: [{ type: "tool_use", id: "i", name: "Read" }],
    },
  });
  const reject = a.active.reject;
  a.frame({ type: "result", is_error: true, result: "failed", modelUsage: { m: { contextWindow: 100 } } });
  expect(reject).toHaveBeenCalled();
  expect(events.map((e) => e.type)).toEqual(["native", "text", "tool", "usage"]);
  expect(events.at(-1).used).toBe(15);
});

// 使用真实宿主和落盘历史，只替换付费服务。记录传给适配器的实际首轮。
const direct = (s: any, _dir: string, emit: Function) => ({
  async send(text: string) {
    received.push({ text, id: s.nativeId });
    emit({ type: "native", id: s.sessionId });
    emit({ type: "text", delta: "答复 " + text.slice(-1) });
  },
  async close() {},
});
it.each(["codex", "claude", "agy", "dsh", "opencode"])(
  "%s 公开分支只继承指定前缀，回退恢复输入，重启不复投",
  async (provider) => {
    host.factory = direct;
    const root = await host.call("createSession", { topicId: home.topicId, provider });
    const post = (s: ChatSession, text: string, id: string) =>
      host.call("sendMessage", { ...s, text, clientOperationId: id });
    await post(root, "甲", "one");
    await post(root, "乙", "two");
    const original = (await host.call("getSnapshot", root)).messages;
    const branch = { ...root, mode: "public", messageId: original[1].id, clientOperationId: "fork" };
    const [a, b] = await Promise.all([
      host.call("branchSession", branch),
      host.call("branchSession", branch),
    ]);
    expect(a).toEqual(b);
    const child = { ...a, topicId: home.topicId };
    const before = await host.call("getSnapshot", child);
    expect(before.session.nativeId).toBeUndefined();
    expect(before.session.source.anchor).toBe(original[1].id);
    expect(before.messages.map((m: any) => m.text)).toEqual(["甲", "答复 甲"]);
    const rewind = await host.call("branchSession", {
      ...branch,
      messageId: original[2].id,
      clientOperationId: "rewind",
    });
    await host.close();
    host = new Host(dir, undefined, direct);
    const restored = await host.call("getSnapshot", { ...rewind, topicId: home.topicId });
    expect(restored.draft.text).toBe("乙");
    expect(restored.messages).toHaveLength(2);
    expect(received).toHaveLength(2);
    await post(child, "丙", "continue");
    expect(received.at(-1).id).toBeUndefined();
    expect(received.at(-1).text).toContain("甲");
    expect(received.at(-1).text).not.toContain("乙");
    await post(child, "丁", "next");
    expect(received.at(-1).text).toBe("丁");
    expect((await host.call("getSnapshot", root)).messages).toEqual(original);
    await post(root, "/clear", "clear");
    await expect(host.call("branchSession", { ...branch, clientOperationId: "bad" })).rejects.toThrow(/清空/);
    expect(await host.call("searchSessions", { topicId: home.topicId, query: "甲" })).toContain(
      root.sessionId,
    );
  },
);
it("回执与正文之间故障会回滚；重启和同意图重试只执行一次", async () => {
  host.factory = direct;
  const input = { ...home, text: "原消息", attachmentIds: [], clientOperationId: "intent" };
  await host.call("saveDraft", input);
  host.j.db.exec("CREATE TEMP TRIGGER fail BEFORE INSERT ON messages BEGIN SELECT RAISE(ABORT,'fault'); END");
  await expect(host.call("sendMessage", input)).rejects.toThrow("fault");
  expect(received).toHaveLength(0);
  expect((await snap()).session.status).toBe("idle");
  await host.close();
  host = new Host(dir, undefined, direct);
  expect(await host.call("getReceipt", input)).toBeNull();
  expect((await snap()).draft.clientOperationId).toBe("intent");
  await host.call("sendMessage", input);
  expect(await host.call("getReceipt", input)).toEqual(await host.call("sendMessage", input));
  expect(received).toHaveLength(1);
  const { session } = await snap();
  expect(session.unread).toBe(1);
  await host.call("selectSession", home);
  await host.call("markRead", { ...home, seq: session.seq });
  expect((await snap()).session.unread).toBe(1);
  await host.call("markRead", { ...home, seq: (await snap()).session.seq });
  expect((await snap()).session.unread).toBe(0);
});
it("问题只接受声明的选择和非空自由文本，答复后拒绝重复", async () => {
  host.factory = (_s: any, _dir: string, _emit: Function, ask: Function) => ({
    async send() {
      await ask({
        id: "q",
        title: "问题",
        kind: "question",
        questions: [
          { id: "x", multiple: true, options: ["甲", "乙"] },
          { id: "y", options: [] },
        ],
      });
    },
    async close() {},
  });
  await send();
  const requestId = (await snap()).messages.at(-1).request.requestId;
  const respond = (x: string[], y = "好") =>
    host.call("respond", { ...home, requestId, answers: { x, y: [y] } });
  for (const x of [["丙"], ["甲", "甲"], []]) await expect(respond(x)).rejects.toThrow("答案");
  await expect(respond(["甲"], " ")).rejects.toThrow("答案");
  await respond(["甲", "乙"]);
  await expect(respond(["甲"])).rejects.toThrow("失效");
});
it.each(["native", "tip"])("%s 核对检查点、旧轮与子会话身份", async (mode) => {
  // 只有旧的同身份会话保留原生分支。主 Bot 到子会话必须重建角色和工具。
  home = host.j.public(host.j.create("a",dir,"原生旧会话",{provider:"codex"}));
  host.factory = (s: any, _dir: string, emit: Function) => ({
    async send(text: string) {
      emit({ type: "native", id: s.sessionId, fork: mode });
      emit({ type: "checkpoint", id: text });
      emit({ type: "text", delta: text });
    },
    async fork(id: string) {
      return "new-" + id;
    },
    async close() {},
  });
  await send();
  await host.call("sendMessage", { ...home, text: "two", clientOperationId: "second" });
  const rows = (await snap()).messages;
  const old = await host.call("getBranchOffer", { ...home, messageId: rows[1].id });
  expect(old.mode).toBe(mode === "tip" ? "public" : "native");
  const child = await host.call("branchSession", {
    ...home,
    mode,
    messageId: rows[3].id,
    clientOperationId: "split",
  });
  expect((await host.call("getSnapshot", { ...home, ...child })).session.nativeId).toBe("new-two");
});

it("Codex 指定回复终点并拒绝服务忽略 lastTurnId 的副本", async () => {
  const adapter = new RpcAdapter({ provider: "codex", cwd: dir, nativeId: "source" }, dir, vi.fn(), vi.fn());
  adapter.init = vi.fn();
  const call = vi
    .fn()
    .mockResolvedValueOnce({ thread: { id: "child", turns: [{ id: "first" }] } })
    .mockResolvedValueOnce({ thread: { id: "child2", turns: [{ id: "later" }] } });
  adapter.rpc = { call };
  expect(await adapter.fork("first")).toBe("child");
  expect(call).toHaveBeenCalledWith(
    "thread/fork",
    expect.objectContaining({
      threadId: "source", lastTurnId: "first",
      sandbox: "read-only", approvalPolicy: "on-request", approvalsReviewer: "user",
    }),
  );
  await expect(adapter.fork("first")).rejects.toThrow("终点");
});
it.each(["agy", "dsh", "opencode"])("%s 只在同时确认 fork 和恢复时复制原生会话", async (provider) => {
  const adapter = new RpcAdapter({ provider, cwd: dir, nativeId: "source" }, dir, vi.fn(), vi.fn());
  adapter.init = vi.fn();
  adapter.rpc = { call: vi.fn(async () => ({ sessionId: "child" })) };
  adapter.caps = { sessionCapabilities: { fork: {} } };
  await expect(adapter.fork()).rejects.toThrow("恢复");
  expect(adapter.rpc.call).not.toHaveBeenCalled();
  adapter.caps.loadSession = true;
  adapter.mcpServers = [{ name: "dashbear_role", command: process.execPath, args: [], env: [] }];
  expect(await adapter.fork()).toBe("child");
  expect(adapter.rpc.call).toHaveBeenCalledWith("session/fork", {
    sessionId: "source",
    cwd: dir,
    mcpServers: [],
  });
});
it("首次发送前连接就绪时保存原生身份，不能把只读权限外推到其他端", async () => {
  host.factory = (s: any, d: string, emit: Function) => ({
    ...direct(s, d, () => {}),
    async prepare() {
      emit({ type: "native", id: "prepared", fork: "tip" });
    },
  });
  const readonly = await host.call("setOption", { ...home, permission: "readOnly" });
  expect(readonly.permission).toBe("readOnly");
  await send();
  expect((await snap()).session.nativeId).toBe("prepared");
  for (const provider of ["claude", "dsh", "agy", "opencode"])
    await expect(
      host.call("createSession", { topicId: "a", provider, permission: "readOnly" }),
    ).rejects.toThrow("权限");
});
it("大历史切换测量，跨话题无法通过全文检索或分支查看记录", async () => {
  const start = performance.now();
  const j = host.j;
  const write = j.db.prepare("INSERT INTO messages VALUES(?,?,?)");
  j.transaction(() => {
    for (let i = 0; i < 12007; i++)
      write.run(
        home.sessionId,
        "m" + i,
        JSON.stringify({
          type: i % 2 ? "assistant" : "user",
          text: "测量-" + i,
          id: "m" + i,
          turnId: String(i >> 1),
          createdAt: i,
        }),
      );
  });
  const reads = [];
  for (let i = 0; i < 5; i++) {
    const t = performance.now();
    const tail = await snap();
    expect(tail.messages).toHaveLength(120);
    expect(tail.messages[0].id).toBe("m11887");
    reads.push(Math.round(performance.now() - t));
  }
  const full = vi.spyOn(j, "messages");
  let page = await snap();
  const all = page.messages.map((m: any) => m.id);
  j.message(j.session(home), { type: "notice", text: "翻页时实时追加" });
  while (page.earlier) {
    page = await host.call("readHistory", { ...home, before: all[0] });
    expect(page.messages.length).toBeLessThanOrEqual(120);
    all.unshift(...page.messages.map((m: any) => m.id));
  }
  expect(all).toEqual(Array.from({ length: 12007 }, (_, i) => "m" + i));
  const next = await host.call("readHistory", { ...home, after: "m6" });
  expect(next.messages[0].id).toBe("m7");
  expect((await host.call("readHistory", { ...home, around: "m32" })).messages[32].id).toBe("m32");
  expect(await host.call("findMessages", { ...home, query: "测量-11887" })).toEqual(["m11887"]);
  expect(full).not.toHaveBeenCalled();
  console.log(
    "12007 records, 120/page ms",
    reads,
    "including full traversal",
    Math.round(performance.now() - start),
  );
  const other = (await host.call("listBotSessions", "b", dir)).sessions[0];
  await expect(host.call("readHistory", { ...other, around: "m32" })).rejects.toThrow();
  await expect(host.call("findMessages", { ...home, topicId: "b", query: "测量" })).rejects.toThrow();
  expect((await host.call("getBranchOffer", { ...home, messageId: "m32" })).rewind).toBe(true);
  expect(await host.call("searchSessions", { topicId: "b", query: "测量-100" })).toEqual([]);
  expect((await host.call("getBranchOffer", { ...other, messageId: "m9999" })).mode).toBe("unsupported");
  const offer = await host.call("getBranchOffer", { ...home, messageId: "m9999" });
  expect(offer.truncated).toBe(true);
});

// 故障发生在宿主子进程内，另一个进程从标准输入接收提示词并落盘计数。
// 即使宿主来不及写回结果，接收记录也独立存在。
const sink =
  "require('node:fs').appendFileSync(process.argv[1],require('node:fs').readFileSync(0,'utf8')+'\\n')";
const scenario = String.raw`
 const [root,stage,dir,sink] = process.argv.slice(1);
 const {Host}=require(root+'/host.cjs'), {Live}=require(root+'/live.cjs');
 (async()=>{
   const h=new Host(dir,()=>{},()=>({
     async prepare(){if(stage==='prepare')process.exit(70)},
     async send(text){
       const result=require('node:child_process').spawnSync(process.execPath,['-e',sink,dir+'/wire'],{input:text,windowsHide:true});
       if(result.status)throw Error('接收端失败');
       if(stage==='received')process.exit(74);
     },async close(){}
   }));
   const {bot}=await h.call('listBotSessions','a',dir);
   const request={sessionId:bot.homeChatId,topicId:'a',text:'test',clientOperationId:'msg',attachmentIds:[]};
   await h.call('saveDraft',request);
   if(stage==='transaction')h.j.operation=new Proxy(h.j.operation,{apply(fn,target,args){if(args[3])process.exit(71);return fn.apply(target,args)}});
   if(stage==='stored')Live.prototype.start=()=>process.exit(72);
   if(stage==='dispatching'){
     const mark=h.j.delivery.bind(h.j);
     h.j.delivery=(...args)=>{mark(...args);process.exit(73)};
   }
   await h.call('sendMessage',request);
   await new Promise(setImmediate);
   process.exit(75);
 })().catch(e=>{console.error(e);process.exit(1)});
`;
it.each([
  ["prepare", 70, null, 0, 1],
  ["transaction", 71, null, 0, 1],
  ["stored", 72, "stored", 0, 1],
  ["dispatching", 73, "unknown", 0, 0],
  ["received", 74, "unknown", 1, 1],
  ["completed", 75, "completed", 1, 1],
] as const)("宿主退出 %s，按接收端记录核对恢复及同号并发", async (stage, code, state, before, after) => {
  await host.close();
  const child = spawnSync(
    process.execPath,
    ["-e", scenario, path.dirname(load.resolve("../desktop/lib/chat/host.cjs")), stage, dir, sink],
    { windowsHide: true, encoding: "utf8" },
  );
  expect(child.status, child.stderr).toBe(code);
  const wire = path.join(dir, "wire");
  const count = () => (existsSync(wire) ? readFileSync(wire, "utf8").trim().split("\n").length : 0);
  const openReceiver = () =>
    new Host(
      dir,
      () => {},
      () => ({
        async send(text: string) {
          expect(
            spawnSync(process.execPath, ["-e", sink, wire], { input: text, windowsHide: true }).status,
          ).toBe(0);
        },
        async close() {},
      }),
    );
  host = openReceiver();
  const receipt = () => host.call("getReceipt", { ...home, clientOperationId: "msg" });
  const prior = await receipt();
  expect(prior?.delivery ?? null).toBe(state);
  expect(count()).toBe(before);
  const original = await snap();
  expect(original.messages.filter((m: any) => m.type === "user")).toHaveLength(state ? 1 : 0);
  if (!state) expect(original.draft.text).toBe("test");
  if (state === "stored") {
    await host.call("saveDraft", { ...home, text: "下一条", attachmentIds: [] });
    await expect(
      host.call("sendMessage", { ...home, text: "不同", clientOperationId: "msg" }),
    ).rejects.toThrow("不同消息");
    await expect(
      host.call("sendMessage", { ...home, text: "/clear", clientOperationId: "new" }),
    ).rejects.toThrow("重试");
  }
  const replies = await Promise.all([send(), send(), send()]);
  const result = await receipt();
  expect(result.delivery).toBe(state === "unknown" ? "unknown" : "completed");
  for (const r of replies) expect(r.turnId).toBe(result.turnId);
  if (prior) expect(result.messageId).toBe(prior.messageId);
  await host.close();
  host = openReceiver();
  expect(await send()).toEqual(result);
  expect(count()).toBe(after);
  if (after) expect(readFileSync(wire, "utf8")).toBe("test\n");
  const recovered = await snap();
  if (state === "stored") expect(recovered.draft.text).toBe("下一条");
  expect(recovered.messages.filter((m: any) => m.type === "user")).toMatchObject([
    { id: result.messageId, delivery: result.delivery },
  ]);
});

it("交错的 Claude 子任务、Codex 协作状态与主回答在重开后仍各自独立", async () => {
  const { Live } = load("../desktop/lib/chat/live.cjs");
  const s = host.j.session(home);
  s.status = "replying";
  s.turnId = "turn";
  const live = new Live(host, s);
  const emit = (e: any) => live.event(e);
  const c = new ClaudeAdapter(s, dir, emit);
  c.active = {};
  c.frame({ type: "system", subtype: "task_started", task_type: "local_bash", task_id: "shell" });
  c.frame({
    type: "system",
    subtype: "task_started",
    task_type: "local_agent",
    task_id: "task",
    tool_use_id: "A",
  });
  c.frame({
    type: "assistant",
    parent_tool_use_id: "A",
    message: { content: [{ type: "text", text: "复核站点" }] },
  });
  c.frame({
    type: "assistant",
    parent_tool_use_id: "B",
    message: { content: [{ type: "text", text: "重算均值" }] },
  });
  c.frame({ type: "assistant", message: { id: "answer", content: [{ type: "text", text: "主回答" }] } });
  c.frame({
    type: "system",
    subtype: "task_notification",
    task_id: "task",
    status: "failed",
    summary: "缺少原件",
  });
  c.frame({
    type: "user",
    message: { content: [{ type: "tool_result", tool_use_id: "B", content: "完成" }] },
  });
  const rpc = new RpcAdapter(s, dir, emit);
  rpc.active = {};
  rpc.id = "main";
  rpc.frame({
    method: "item/completed",
    params: {
      threadId: "main",
      item: {
        type: "collabAgentToolCall",
        tool: "wait",
        agentsStates: { C: { status: "completed", message: "已标注" } },
      },
    },
  });
  await host.close();
  host = open();
  const { messages } = await snap();
  const agents = messages.filter((m: any) => m.agent);
  expect(agents.map((m: any) => [m.agent.id, m.agent.status])).toEqual([
    ["A", "failed"],
    ["B", "completed"],
    ["C", "completed"],
  ]);
  expect(agents[0].text).toContain("复核站点");
  expect(agents[0].text).not.toContain("重算均值");
  expect(messages.filter((m: any) => m.type === "assistant").map((m: any) => m.text)).toEqual(["主回答"]);
});

it.each(["agy", "dsh", "opencode"])("%s 只保存内联媒体，重开可读，外链和缺失文件有说明", async (provider) => {
  const { Live } = load("../desktop/lib/chat/live.cjs");
  const s = host.j.session(home);
  s.status = "replying";
  const live = new Live(host, s);
  const rpc = new RpcAdapter({ ...s, provider }, dir, (e: any) => live.event(e));
  rpc.active = {};
  rpc.id = "main";
  for (const content of [
    { type: "resource", resource: { text: "样本,48" } },
    { type: "resource_link", uri: "file:///private" },
  ])
    rpc.frame({
      method: "session/update",
      params: { sessionId: "main", update: { sessionUpdate: "agent_message_chunk", content } },
    });
  await host.close();
  host = open();
  const { messages } = await snap();
  expect(messages.some((m: any) => m.agent)).toBe(false);
  expect(messages[1].text).toContain("外部资源未加载");
  const id = messages[0].attachments[0].id;
  expect(Buffer.from(await host.call("readAttachment", { ...home, id })).toString()).toBe("样本,48");
  const other = (await host.call("listBotSessions", "b", dir)).sessions[0];
  await expect(host.call("readAttachment", { ...other, id })).rejects.toThrow("不属于");
  await expect(host.call("removeAttachment", { ...home, id })).rejects.toThrow();
  rmSync(path.join(host.j.files, id));
  await expect(host.call("readAttachment", { ...home, id })).rejects.toThrow("丢失");
});

it.each(["opencode", "agy", "dsh"])("%s 的子会话通知只认本根会话、真实提供方和本次增量", (provider) => {
  const emit = vi.fn();
  const rpc = new RpcAdapter({ ...home, provider }, dir, emit);
  rpc.active = {};
  rpc.id = "root";
  const method = provider === "agy" ? "antigravity/session/child_update" : "opencode/session/child_update";
  const params = {
    rootSessionId: "root",
    childSessionId: "child",
    parentSessionId: "parent",
    type: "status",
    state: "failed",
    status: "failed",
    error: provider === "agy" ? "失败" : { message: "失败" },
  };
  rpc.frame({ method, params: { ...params, rootSessionId: "other" } });
  rpc.frame({ method, params: { ...params, _meta: { isReplay: true } } });
  rpc.frame({
    method,
    params: {
      ...params,
      type: "update",
      update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "不应记录" } },
    },
  });
  expect(emit).not.toHaveBeenCalled();
  rpc.frame({ method, params });
  if (provider === "dsh") expect(emit).not.toHaveBeenCalled();
  else
    expect(emit).toHaveBeenCalledWith(
      expect.objectContaining({ type: "agent", id: "child", status: "failed", detail: "失败" }),
    );
});

// 批注必须由日志证明来源，不能用来自界面的摘录或另一会话的文件名替代。
function noteFixture() {
  const j = host.j,
    s = j.session(home);
  const png = (name: string, b: number) =>
    j.upload(s, { name, mime: "image/png", bytes: new Uint8Array([b, 2, 3]) });
  const source = png("图.png", 1),
    marked = png("标记图1.png", 2);
  j.file(s, source.id, "claim");
  const m = j.message(s, { type: "user", text: "甲乙甲", attachments: [source] });
  const text = { kind: "text", messageId: m.id, start: 2, text: "甲", comment: "核对第二处" };
  const image = { kind: "image", messageId: m.id, source, marked, comment: "检查此点", x: 0.125, y: 0.75 };
  const data = {
    ...home,
    attachmentIds: [],
    text: "补充问题",
    notes: [text, image],
    clientOperationId: "annotated",
  };
  return { s, j, m, source, marked, text, image, data };
}
it("批注随普通消息交付。重开保留来源、修改后的草稿与标记副本，操作号只认同一批意见", async () => {
  const { data, text, image, marked, source } = noteFixture();
  await host.call("saveDraft", data);
  await host.close();
  host = open();
  expect((await snap()).draft.notes).toEqual(data.notes);
  const later = { ...data, notes: [{ ...text, comment: "发送期间另存的版本" }] };
  await host.call("saveDraft", later);
  const result = await host.call("sendMessage", data);
  expect(await host.call("sendMessage", data)).toEqual(result);
  await expect(host.call("sendMessage", later)).rejects.toThrow(/不同消息/);
  expect(received).toHaveLength(1);
  expect(received[0].text).toContain("核对第二处");
  expect(received[0].text).toContain("12.50%");
  expect(received[0].text).toContain("检查此点");
  expect(received[0].text).toContain("补充问题");
  expect(received[0].text).not.toContain("引用会话消息");
  expect(received[0].files.map((f: any) => [f.id, f.data])).toEqual([[marked.id, "AgID"]]);
  await host.close();
  host = open();
  const snapshot = await snap();
  expect(snapshot.draft.notes).toEqual(later.notes);
  expect(snapshot.messages.find((m: any) => m.id === result.messageId).notes).toEqual([text, image]);
  expect(
    Array.from(await host.call("readAttachment", { ...home, id: source.id, expectedSha256: source.sha256 })),
  ).toEqual([1, 2, 3]);
  await expect(host.call("removeAttachment", { ...home, id: marked.id })).rejects.toThrow();
});
it("跨课题、跨会话、伪造选文和错误坐标均拒绝，批注不能混入命令、插话或队列", async () => {
  const { data, text, image } = noteFixture();
  const other = (await host.call("listBotSessions", "b", dir)).sessions[0];
  const child = await host.call("createSession", { topicId: "a", title: "其他", provider: "dsh" });
  for (const scope of [other, child]) {
    await expect(host.call("saveDraft", { ...data, ...scope })).rejects.toThrow(/不属于/);
    await expect(host.call("sendMessage", { ...data, ...scope })).rejects.toThrow(/不属于/);
  }
  for (const note of [
    { ...text, start: 1 },
    { ...text, comment: " " },
    { ...image, y: NaN },
    { ...image, x: 2 },
    { ...image, source: image.marked },
    { ...image, marked: image.source },
  ]) {
    await expect(host.call("sendMessage", { ...data, notes: [note] })).rejects.toThrow();
  }
  for (const command of ["/btw 另问", "/clear", "/compact", "/fork"])
    await expect(host.call("sendMessage", { ...data, text: command })).rejects.toThrow(/普通消息/);
  for (const op of ["queueMessage", "steerMessage"])
    await expect(host.call(op, data)).rejects.toThrow(/普通消息/);
  expect(received).toHaveLength(0);
});
it.each(["source", "marked", "legacy"] as const)(
  "图片批注拒绝被替换或缺原始摘要的 %s，保留原草稿",
  async (key) => {
    const { j, m, data, image } = noteFixture();
    await host.call("saveDraft", data);
    if (key === "legacy") {
      m.attachments = structuredClone(m.attachments);
      delete m.attachments[0].sha256;
      j.db.prepare("UPDATE messages SET data=? WHERE id=?").run(JSON.stringify(m), m.id);
    } else writeFileSync(path.join(j.files, image[key].id), Buffer.from([3, 2, 3]));
    await expect(host.call("sendMessage", data)).rejects.toThrow(/校验失败|来源/);
    expect(received).toHaveLength(0);
    expect((await snap()).draft.notes).toEqual(data.notes);
    expect((await snap()).messages[0]).toEqual(m);
  },
);

it("随稿图片必须属于本条附件，框选范围不能越界，交付原图与独立副本", async () => {
  const { j, s, image, data } = noteFixture();
  const source = j.upload(s, { name: "原图.png", mime: "image/png", bytes: new Uint8Array([5, 6, 7]) });
  const note = { ...image, source, messageId: undefined, box: { width: 0.25, height: 0.1 } };
  const input = { ...data, notes: [note], text: "" };
  await expect(host.call("sendMessage", input)).rejects.toThrow(/来源/);
  const request = { ...input, attachmentIds: [source.id] };
  await expect(
    host.call("sendMessage", { ...request, notes: [{ ...note, box: { width: 1, height: 1 } }] }),
  ).rejects.toThrow(/超出/);
  await host.call("saveDraft", request);
  await host.call("sendMessage", request);
  expect(received[0].files.map((f: any) => f.id)).toEqual([source.id, image.marked.id]);
  expect(received[0].text).toContain("本条附件");
  expect(received[0].text).toContain("框宽 25.00%");
  expect((await snap()).draft.notes).toBeUndefined();
});

it("待答时保留批注草稿，授权答复不携带意见", async () => {
  const { data } = noteFixture();
  await send();
  await host.call("saveDraft", { ...data, clientOperationId: undefined });
  const requestId = (await snap()).messages.at(-1).request.requestId;
  await host.call("respond", { ...home, requestId, optionId: "yes" });
  await vi.waitFor(() => expect(received).toHaveLength(2));
  expect(JSON.stringify(received)).not.toContain("检查此点");
  expect((await snap()).draft.notes).toEqual(data.notes);
});

// 同一执行者可跨轮次复用，只有本轮卡片 ID 是历史分页和审批的稳定锚点。
function childStream(turnId = "child-turn") {
  const { Live } = load("../desktop/lib/chat/live.cjs");
  const s = host.j.session(home);
  s.turnId = turnId;
  s.status = "replying";
  return new Live(host, s);
}
const tree = () => host.call("listChildTasks", home);
const childPage = (card: string, query = {}) => host.call("readChildHistory", { ...home, card, ...query });
it("交错分片、超长文本与跨页追加按卡片隔离，重开仅缺终态，旧光标不能跨卡片", async () => {
  const live = childStream();
  const inputs = Array.from({ length: 128 }, (_, i) => "分片" + i + "|");
  for (const detail of inputs) {
    live.event({ type: "agent", id: "A", detail, chunk: true });
    live.event({ type: "agent", id: "B", detail: "另一路", chunk: true });
  }
  const long = "长".repeat(8191) + "😀末尾";
  live.event({ type: "agent", id: "A", detail: long });
  const [b, a] = await tree();
  expect(JSON.stringify(a)).not.toContain("分片");
  const tail = await childPage(a.id);
  expect(tail.events).toHaveLength(50);
  live.event({ type: "agent", id: "A", detail: "token=masked", status: "completed" });
  const more = await childPage(a.id, { after: tail.events.at(-1).seq });
  expect(more.events.map((e: any) => e.text)).toEqual(["token=***"]);
  await expect(childPage(b.id, { before: tail.events[0].seq })).rejects.toThrow(/位置/);
  await host.close();
  host = open();
  let page = await childPage(a.id),
    all = page.events;
  while (page.earlier) {
    page = await childPage(a.id, { before: page.events[0].seq });
    all = [...page.events, ...all];
  }
  expect(all.map((e: any) => e.text).join("")).toBe(inputs.join("") + long + "token=***");
  expect((await childPage(b.id)).status).toBe("unknown");
  expect((await childPage(a.id)).status).toBe("completed");
  const sibling = await host.call("createSession", { topicId: "a", title: "同名" });
  await expect(host.call("readChildHistory", { ...sibling, card: a.id })).rejects.toThrow();
  await host.call("listBotSessions", "b", dir);
  await expect(host.call("readChildHistory", { ...home, topicId: "b", card: a.id })).rejects.toThrow();
});
it("原生父任务迟到、同名、同轮重跑、歧义、环与不同轮孤儿不猜测归属", async () => {
  const live = childStream(),
    c = new ClaudeAdapter(home, dir, (e: any) => live.event(e), vi.fn());
  c.active = {};
  const start = (task_id: string, tool_use_id: string, parent_task_id?: string, run_id = "r1") =>
    c.frame({
      type: "system",
      subtype: "task_started",
      task_id,
      run_id,
      task_type: "local_agent",
      tool_use_id,
      parent_task_id,
      subagent_type: "复验",
    });
  start("child", "toolA", "parent");
  expect((await tree())[0].unresolved).toBe(true);
  start("parent", "toolB");
  const [b, a] = await tree();
  expect(a.parentId).toBe(b.id);
  start("parent", "toolB", undefined, "r2");
  const next = (await tree()).find((m: any) => m.id === a.id);
  expect(next.parentId).toBeUndefined();
  expect(next.unresolved).toBe(true);
  for (const [id, parent] of [
    ["D", "E"],
    ["E", "D"],
    ["F", "D"],
    ["F", "E"],
  ])
    live.event({ type: "agent", id, parent });
  const later = childStream("other");
  later.event({ type: "agent", id: "K", parent: "toolA" });
  for (const m of (await tree()).filter((x: any) => ["D", "E", "F", "K"].includes(x.agentId)))
    expect(m.unresolved).toBe(true);
});
it("旧摘要明确缺口，工作会话只读，创建普通聊天不能伪造派工身份", async () => {
  const j = host.j,
    s = j.session(home);
  const old = j.message(s, {
    type: "agent",
    text: "旧",
    agent: { id: "old", name: "旧", status: "failed", entries: ["残留"], omitted: 20 },
  });
  j.message(s, {
    type: "request",
    text: "过期请求",
    request: { agentMessageId: old.id, state: "expired", title: "过期请求" },
  });
  expect(await childPage(old.id)).toMatchObject({ legacy: true, omitted: 20, events: [{ text: "残留" }] });
  const worker = j.create("a", dir, "复验", { parentSessionId: s.sessionId, provider: "codex" }, "worker");
  j.message(worker, { type: "assistant", text: "只读答复" });
  expect((await host.call("readHistory", worker)).messages[0].text).toBe("只读答复");
  for (const op of ["sendMessage", "stopAgent", "saveDraft", "respond", "selectSession", "getOptions"])
    await expect(host.call(op, worker)).rejects.toThrow(/仅供回看/);
  await expect(host.call("createSession", { ...home, role:"worker",roleId:"core" })).rejects.toThrow(/请通过新建副课题 Bot/);
  const sub = await host.call("createSession", { topicId: home.topicId, role: "worker", parentSessionId: s.sessionId });
  expect(sub.role).toBe("subchat");
});
it("待答与终态按原消息保存，读取历史不触发回调", async () => {
  const live = childStream();
  let delivered = false;
  const p = live
    .ask({
      id: "ask",
      kind: "approval",
      title: "检查？",
      agentID: "A",
      options: [{ id: "no", label: "拒绝" }],
    })
    .then(() => {
      delivered = true;
    });
  const [a] = await tree();
  const current = await childPage(a.id);
  expect(current.events.at(-1)).toMatchObject({ request: "pending", requestId: a.requestId });
  expect(delivered).toBe(false);
  live.answer({ requestId: a.requestId, optionId: "no" });
  await p;
  expect((await childPage(a.id)).events.at(-1).request).toBe("answered");
});
