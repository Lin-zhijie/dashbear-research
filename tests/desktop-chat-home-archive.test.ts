import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const req = createRequire(import.meta.url);
const { Host } = req("../desktop/lib/chat/host.cjs");
const { RpcAdapter } = req("../desktop/lib/chat/rpc-adapter.cjs");
const topicId = "archive_home";
const homeThread = randomUUID(),
  childThread = randomUUID();
type Call = { method: string; params: any };
type Connection = { calls: Call[] };
const archived = (id: string) =>
  Object.assign(Error(`session ${id} is archived. Run \`codex unarchive ${id}\` to unarchive it first.`), {
    code: -32600,
  });
const misclassified: [string, (id: string) => Error][] = [
  ["其它线程 ID", () => archived(randomUUID())],
  ["其它 -32600 错误", (id) => Object.assign(Error(`session ${id} is unavailable`), { code: -32600 })],
];

describe("主聊天 Codex 归档线程恢复", () => {
  let root: string, host: any, scope: any, adapter: any;
  let connections: Connection[], archivedThreads: Set<string>, lostThread: boolean;
  const replacement = randomUUID();
  let resumeFailure: ((id: string) => Error | undefined) | undefined, unarchiveFailure: Error | undefined;
  function open() {
    host = new Host(
      root,
      () => {},
      (s: any, base: string, emit: Function, ask: Function, ...extra: any[]) => {
        const connection: Connection = { calls: [] };
        connections.push(connection);
        const rpc = {
          async call(method: string, params: any = {}) {
            connection.calls.push({ method, params });
            switch (method) {
              case "account/read":
                return { account: null };
              case "config/read":
                return { config: {} };
              case "mcpServerStatus/list":
                return { data: [{ name: "dashbear_role", tools: { research_get_guidance: {} } }] };
              case "thread/start":
              case "thread/resume": {
                const id =
                  method === "thread/start"
                    ? s.role === "home"
                      ? lostThread
                        ? replacement
                        : homeThread
                      : childThread
                    : params.threadId;
                if (method === "thread/resume") {
                  const failure = resumeFailure?.(id) ?? (archivedThreads.has(id) ? archived(id) : undefined);
                  if (failure) throw failure;
                }
                const sandbox =
                  params.sandbox === "workspace-write"
                    ? "workspaceWrite"
                    : params.sandbox === "danger-full-access"
                      ? "dangerFullAccess"
                      : "readOnly";
                return {
                  thread: { id, cwd: s.cwd, modelProvider: "openai" },
                  model: "original",
                  sandbox: { type: sandbox },
                  approvalPolicy: params.approvalPolicy,
                  approvalsReviewer: params.approvalsReviewer ?? "user",
                };
              }
              case "thread/read":
                if (lostThread)
                  throw Object.assign(Error("thread not loaded: " + params.threadId), { code: -32600 });
                return { thread: { id: params.threadId, cwd: s.cwd, modelProvider: "openai", source: "vscode" } };
              case "thread/unarchive":
                if (unarchiveFailure) throw unarchiveFailure;
                archivedThreads.delete(params.threadId);
                return { thread: { id: params.threadId, cwd: s.cwd, modelProvider: "openai" } };
              case "turn/start":
                return { turn: { id: "native-turn" } };
              default:
                return {};
            }
          },
          notify() {},
          answer() {},
          async close() {},
        };
        adapter = new RpcAdapter(
          s,
          base,
          emit,
          ask,
          () => rpc,
          async () => ({ args: [], env: {} }),
          ...extra,
        );
        return adapter;
      },
    );
  }
  const closeHost = async () => {
    const current = host;
    host = null;
    await current?.close();
  };
  const call = (method: string, params: any = {}, target = scope) =>
    host.call(method, { ...target, ...params }, root);
  const snapshot = (target = scope) => call("getSnapshot", {}, target);
  const send = (text: string, clientOperationId: string, target = scope, extra: any = {}) =>
    call("sendMessage", { ...extra, text, clientOperationId }, target);
  const calls = () => connections.at(-1)?.calls ?? [];
  const waitForCall = async (method: string) => {
    let found: Call | undefined;
    await vi.waitFor(() => {
      found = calls().find((call) => call.method === method);
      expect(found).toBeTruthy();
    });
    return found!;
  };
  async function completeTurn(target = scope) {
    const turn = await waitForCall("turn/start");
    adapter.frame({
      method: "turn/completed",
      params: { threadId: turn.params.threadId, turn: { id: "native-turn", status: "completed" } },
    });
    await vi.waitFor(async () => expect((await snapshot(target)).session.status).toBe("idle"));
  }
  async function seed(role: "home" | "parallel" | "subchat" = "home") {
    const { bot } = await host.call("listBotSessions", topicId, root);
    scope =
      role === "home"
        ? { topicId, sessionId: bot.homeChatId }
        : { topicId, sessionId: (await host.call("createSession", { topicId, title: "子会话", ...(role === "parallel" ? { roleId: "core", parallel: true } : {}) }, root)).sessionId };
    const op = randomUUID(),
      threadId = role === "home" ? homeThread : childThread;
    await send("初始消息", op);
    await completeTurn();
    expect((await snapshot()).session.nativeId).toBe(threadId);
    await closeHost();
    archivedThreads.add(threadId);
    connections = [];
    open();
    return op;
  }
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "chat-home-archive-"));
    connections = [];
    archivedThreads = new Set();
    lostThread = false;
    resumeFailure = undefined;
    unarchiveFailure = undefined;
    adapter = undefined;
    open();
  });
  afterEach(async () => {
    await closeHost();
    rmSync(root, { recursive: true, force: true });
  });

  it("副课题 Bot 在原目录恢复自己的归档线程且不改变主聊天", async () => {
    await seed("parallel");
    const bot = host.j.bot(topicId);
    expect(bot.homeChatId).not.toBe(scope.sessionId);
    await send("继续副对话", randomUUID());
    await completeTurn();
    expect(calls().filter(c => c.method === "thread/resume").map(c => c.params.threadId)).toEqual([childThread, childThread]);
    expect(calls().filter(c => c.method === "thread/unarchive")).toHaveLength(1);
    expect(host.j.bot(topicId).homeChatId).toBe(bot.homeChatId);
    expect((await snapshot({ topicId, sessionId: bot.homeChatId })).messages).toEqual([]);
  });

  it("主聊天恢复已归档线程时核验并解除归档，再恢复原线程且只投递一次", async () => {
    const firstOp = await seed();
    const completed = await call("getReceipt", { clientOperationId: firstOp });
    expect(completed.delivery).toBe("completed");
    expect(await send("初始消息", firstOp)).toEqual(completed);
    expect(connections).toHaveLength(0);

    const op = randomUUID(),
      text = "继续原线程";
    await call("saveDraft", { text, attachmentIds: [], clientOperationId: op });
    const receipt = await send(text, op);
    expect(receipt.delivery).toBe("dispatching");
    const turn = await waitForCall("turn/start");
    expect(connections).toHaveLength(1);
    const history = connections[0]!.calls;
    const resumes = history.filter((call) => call.method === "thread/resume");
    expect(resumes.map((call) => call.params.threadId)).toEqual([homeThread, homeThread]);
    expect(resumes.every((call) => call.params.cwd === root)).toBe(true);
    const reads = history.filter((call) => call.method === "thread/read");
    expect(reads.length).toBeGreaterThan(0);
    expect(reads.every((call) => call.params.threadId === homeThread && call.params.includeTurns === false)).toBe(
      true,
    );
    const unarchive = history.find((call) => call.method === "thread/unarchive");
    expect(unarchive?.params).toEqual({ threadId: homeThread });
    const at = history.indexOf(unarchive!);
    expect(history.indexOf(resumes[0])).toBeLessThan(at);
    expect(history.indexOf(reads[0])).toBeLessThan(at);
    expect(at).toBeLessThan(history.indexOf(resumes[1]));
    expect(history.filter((call) => call.method === "thread/start")).toHaveLength(0);
    expect(history.filter((call) => call.method === "turn/start")).toHaveLength(1);
    expect(turn.params.threadId).toBe(homeThread);
    expect(await send(text, op)).toEqual(receipt);
    expect(history.filter((call) => call.method === "turn/start")).toHaveLength(1);
    expect(history.filter((call) => call.method === "thread/resume")).toHaveLength(2);
    await completeTurn();
  });

  it("原线程确已丢失，主聊天在新线程补齐记忆，重启后不再注入或重复投递", async () => {
    await seed();
    lostThread = true;
    resumeFailure = (id) =>
      id === homeThread
        ? Object.assign(Error("no rollout found for thread id " + id), { code: -32600 })
        : undefined;
    const readTopic = (host.readTopic = vi.fn(async () => ({ goal: "保留这项研究目标" })));
    const op = randomUUID(),
      text = "接着做";
    await Promise.all([send(text, op), send(text, op)]);
    const turn = await waitForCall("turn/start");
    expect(turn.params.threadId).toBe(replacement);
    expect(JSON.stringify(turn.params.input)).toContain("保留这项研究目标");
    expect(calls().filter((c) => c.method === "turn/start")).toHaveLength(1);
    expect(calls().filter((c) => c.method === "thread/start")).toHaveLength(1);
    expect(readTopic).toHaveBeenCalledTimes(1);
    await completeTurn();
    const state = await snapshot();
    expect(state.session.sessionId).toBe(scope.sessionId);
    expect(state.session.nativeId).toBe(replacement);
    expect(JSON.stringify(state)).not.toContain("保留这项研究目标");
    expect(state.session).not.toHaveProperty("codexBinding");
    await closeHost();
    connections = [];
    open();
    host.readTopic = readTopic;
    expect((await send(text, op)).delivery).toBe("completed");
    expect(connections).toHaveLength(0);
    await send("确认", randomUUID());
    const next = await waitForCall("turn/start");
    expect(next.params.threadId).toBe(replacement);
    expect(JSON.stringify(next.params.input)).not.toContain("课题 Bot 接续");
    expect(readTopic).toHaveBeenCalledTimes(1);
    await completeTurn();
  });

  it("解除归档失败时保留完整草稿，不生成回执、新线程或投递", async () => {
    await seed();
    const op = randomUUID(),
      text = "保留这份草稿";
    const { id } = await call("uploadAttachment", {
      name: "记录.txt",
      mime: "text/plain",
      bytes: new Uint8Array([65, 66]),
    });
    const message = { text, attachmentIds: [id], clientOperationId: op };
    await call("saveDraft", message);
    const draft = (await snapshot()).draft;
    unarchiveFailure = Error("unarchive denied");
    await expect(call("sendMessage", message)).rejects.toThrow();
    expect((await snapshot()).draft).toEqual(draft);
    expect(await call("getReceipt", { clientOperationId: op })).toBeNull();
    const history = connections[0]?.calls ?? [];
    expect(history.filter((call) => call.method === "thread/unarchive")).toHaveLength(1);
    expect(history.some((call) => call.method === "thread/start")).toBe(false);
    expect(history.some((call) => call.method === "turn/start")).toBe(false);
  });

  it.each(misclassified)("恢复遇到%s时不会误触发解除归档或新建", async (_label, failure) => {
    await seed();
    resumeFailure = failure;
    await expect(send("继续", randomUUID())).rejects.toThrow();
    const history = connections[0]?.calls ?? [];
    expect(history.filter((call) => call.method === "thread/resume").map((call) => call.params.threadId)).toEqual([
      homeThread,
    ]);
    expect(history.some((call) => call.method === "thread/unarchive")).toBe(false);
    expect(history.some((call) => call.method === "thread/start" || call.method === "turn/start")).toBe(false);
  });

  it("普通子会话遇到已归档原线程时不会自动解除归档", async () => {
    await seed("subchat");
    await expect(send("子会话继续", randomUUID())).rejects.toThrow();
    const history = connections[0]?.calls ?? [];
    expect(history.filter((call) => call.method === "thread/resume").map((call) => call.params.threadId)).toEqual([
      childThread,
    ]);
    expect(history.some((call) => call.method === "thread/unarchive")).toBe(false);
    expect(history.some((call) => call.method === "thread/start" || call.method === "turn/start")).toBe(false);
  });
});
