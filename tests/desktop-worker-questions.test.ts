import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";

const load = createRequire(import.meta.url);
const { Host } = load("../desktop/lib/chat/host.cjs");
const { roleTools } = load("../desktop/lib/chat/role-tools.cjs");
const { RpcAdapter } = load("../desktop/lib/chat/rpc-adapter.cjs");
const { ClaudeAdapter } = load("../desktop/lib/chat/claude.cjs");
const question = {
  kind: "question", taskQuestion: true, title: "需要回答", options: [],
  questions: [{ id: "format", text: "按哪种格式导出？", options: ["CSV", "JSON"] }],
};
const answers = [{ id: "format", values: ["CSV"] }];

// 仅替换模型。让父会话停在收到请求的这一轮，验证真实工具和用户兜底两个出口。
async function setup(request: Record<string, unknown>, mode = "normal") {
  const dir = mkdtempSync(join(tmpdir(), "chat-worker-question-"));
  const catalog = { models: [], commands: [], workModes: ["default"] };
  const inbox: string[] = [];
  const received = vi.fn();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let finishPrevious!: () => void;
  const previous = new Promise<void>((resolve) => { finishPrevious = resolve; });
  const host = new Host(dir, () => {}, (s: any, _: string, emit: Function, ask: Function) => ({
    catalog, discover: async () => catalog,
    async send(text: string) {
      emit({ type: "native", id: "native-" + s.sessionId });
      if (s.role === "subchat" && mode === "mixed") {
        await Promise.all([
          ask({ ...question, taskQuestion: false, title: "私密表单" }).then(received),
          ask(request).then(received),
        ]);
      } else if (s.role === "subchat") received(await ask(request));
      else if (text === "上一轮") await previous;
      else {
        inbox.push(text);
        await gate;
      }
      emit({ type: "text", final: "已完成" });
    },
    close: vi.fn(),
  }));
  onTestFinished(async () => {
    finishPrevious();
    release();
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const topicId = "top_question";
  const { bot } = await host.call("listBotSessions", topicId, dir);
  const parent = host.j.session({ topicId, sessionId: bot.homeChatId });
  if (mode === "disabled") await host.call("saveModelPolicy", {
    version: 1, dispatch: { botApproval: false }, agentDefaults: {}, rolePolicies: {},
    fallback: { mode: "prompt", order: [] },
  });
  if (mode === "failed") vi.spyOn(host, "deliverToParent").mockResolvedValue(false);
  if (mode === "busy") await host.call("sendMessage", {
    topicId, sessionId: parent.sessionId, text: "上一轮", clientOperationId: randomUUID(),
  }, dir);
  const { sessionId } = await host.dispatchWorker(parent, { roleId: "general", title: "导出数据", task: "整理记录" });
  const scope = { topicId, sessionId };
  const snapshot = () => host.call("getSnapshot", scope, dir);
  await vi.waitFor(async () => expect((await snapshot()).session.status).toBe("needs_you"));
  const { requestId } = (await snapshot()).messages.find((m: any) => m.request?.state === "pending").request;
  const input = { sessionId, requestId, answers };
  return { host, parent, dir, scope, input, inbox, received, release, snapshot, finishPrevious };
}

it("派工问题唤醒原 Bot，仅允许它用代答工具回填有效选项", async () => {
  const { host, parent, dir, scope, input, inbox, received, snapshot, release } = await setup(question);
  await vi.waitFor(() => expect(inbox[0]).toContain("【子会话提问】"));
  for (const value of [input.sessionId, input.requestId, "format", "按哪种格式导出？", "CSV", "JSON"])
    expect(inbox[0]).toContain(value);
  expect((await snapshot()).session.workerState).toBe("asking_bot");
  const other = await host.call("createSession", {
    topicId: scope.topicId, roleId: "core", parallel: true, title: "另一位 Bot",
  }, dir);
  await expect(host.answerWorkerQuestion(host.j.session(other), input)).rejects.toThrow();
  await expect(host.answerWorkerQuestion(parent, {
    ...input, answers: [{ id: "format", values: ["无效格式"] }],
  })).rejects.toThrow();
  expect(received).not.toHaveBeenCalled();
  const tools = await roleTools(host.live.get(parent.sessionId).connection, { deferTransport: true });
  try {
    const result = await tools.call({ tool: "dashbear_answer_worker_question", arguments: input });
    expect(result.success, JSON.stringify(result.contentItems)).toBe(true);
  } finally {
    tools.close();
    release();
  }
  await vi.waitFor(() => expect(received).toHaveBeenCalledWith(expect.objectContaining({
    requestId: input.requestId, answers: { format: ["CSV"] },
  })));
  await vi.waitFor(async () => expect((await snapshot()).session.status).toBe("idle"));
});

it("同一执行者同时提问和请求私密输入时，Bot 的审阅状态不会掩盖人工请求", async () => {
  const { host, dir, scope, parent, inbox, snapshot, received } = await setup(question, "mixed");
  await vi.waitFor(() => expect(inbox[0]).toContain("【子会话提问】"));
  expect(inbox[0]).not.toContain("私密表单");
  const { session, messages } = await snapshot();
  expect(session).toMatchObject({ workerState: "needs_you", pendingCount: 2 });
  const idFor = (title: string) => messages.find((m: any) => m.request?.title === title).request.requestId;
  await host.call("respond", {
    ...scope, requestId: idFor("私密表单"), answers: { format: ["JSON"] },
  }, dir);
  expect((await snapshot()).session).toMatchObject({ workerState: "asking_bot", pendingCount: 1 });
  await host.answerWorkerQuestion(parent, {
    sessionId: scope.sessionId, requestId: idFor(question.title), answers,
  });
  await vi.waitFor(() => expect(received).toHaveBeenCalledTimes(2));
});

it("父 Bot 忙时先排队，上一轮结束不会提前转给研究者", async () => {
  const { host, parent, input, inbox, received, snapshot, finishPrevious } = await setup(question, "busy");
  await vi.waitFor(() => expect(parent.reportQueue?.[0]).toMatchObject({ kind: "question", sourceRequestId: input.requestId }));
  expect(inbox).toHaveLength(0);
  finishPrevious();
  await vi.waitFor(() => expect(inbox[0]).toContain(input.requestId));
  expect((await snapshot()).session.workerState).toBe("asking_bot");
  await host.answerWorkerQuestion(parent, input);
  await vi.waitFor(() => expect(received).toHaveBeenCalledOnce());
});

it("父 Bot 未答复时原问题仍可由用户作答", async () => {
  const { host, parent, dir, scope, input, inbox, received, snapshot, release } = await setup(question);
  await vi.waitFor(() => expect(inbox[0]).toContain("【子会话提问】"));
  release();
  await vi.waitFor(async () => expect((await snapshot()).session.workerState).toBe("needs_you"));
  const messages = host.j.snapshot(parent).messages;
  expect(messages.find((m: any) => m.internalDispatch)?.dispatch).toMatchObject({ kind: "attention", state: "waiting" });
  expect(messages.at(-1).dispatch.kind).toBe("attention");
  const reply = { ...scope, requestId: input.requestId, answers: { format: ["JSON"] } };
  await host.call("respond", reply, dir);
  await vi.waitFor(() => expect(received).toHaveBeenCalledWith(expect.objectContaining({ answers: reply.answers })));
});

it.each(["disabled", "failed", "form", "secret"])("%s 不向 Bot 交付问题，保留人工入口", async (mode) => {
  const taskQuestion = mode === "form" ? undefined : mode !== "secret";
  const { host, inbox, snapshot, parent, input } = await setup({ ...question, taskQuestion }, mode);
  await vi.waitFor(async () => expect((await snapshot()).session.workerState).toBe("needs_you"));
  if (mode === "failed") expect(host.deliverToParent).toHaveBeenCalledOnce();
  else await expect(host.answerWorkerQuestion(parent, input)).rejects.toThrow();
  expect(inbox).toHaveLength(0);
});

it("Codex 和 Claude 标出任务问答，含私密字段的整组提问不交给 Bot", async () => {
  const ask = vi.fn(async () => ({ answers: { 0: ["CSV"], private: ["保密"] } }));
  const codex = new RpcAdapter({ provider: "codex" }, "", vi.fn(), ask);
  const prompt = { id: "0", question: "格式", options: [{ label: "CSV" }] };
  await codex.request("item/tool/requestUserInput", { questions: [prompt] }, 1);
  expect(ask).toHaveBeenLastCalledWith(expect.objectContaining({ taskQuestion: true }));
  await codex.request("item/tool/requestUserInput", {
    questions: [prompt, { id: "private", question: "密钥", isSecret: true }],
  }, 2);
  expect(ask).toHaveBeenLastCalledWith(expect.objectContaining({ taskQuestion: false }));
  const claude = new ClaudeAdapter({ provider: "claude" }, "", vi.fn(), ask);
  claude.active = {};
  await claude.permission("AskUserQuestion", { questions: [prompt] }, {});
  expect(ask).toHaveBeenLastCalledWith(expect.objectContaining({ taskQuestion: true }));
});

it.each([true, false])("只对明确提供的原生命令或文件一次性选项映射 accept，标记 %s", async (nativeOnce) => {
  const { host, parent, input, received } = await setup({
    kind: "approval", nativeOnce, title: "只读检查", options: [{ id: "accept", label: "仅允许一次" }],
  });
  const review = host.reviewWorkerApproval(parent, { ...input, decision: "allow", reason: "已核对" });
  if (!nativeOnce) {
    await expect(review).rejects.toThrow("不支持");
    expect(received).not.toHaveBeenCalled();
    return;
  }
  await expect(review).resolves.toMatchObject({ decision: "accept" });
  await vi.waitFor(() => expect(received).toHaveBeenCalledWith(expect.objectContaining({ optionId: "accept" })));
});

it("不能通过代答工具许可操作", async () => {
  const { host, parent, input, received, snapshot } = await setup({
    kind: "approval", title: "确认操作", options: [{ id: "allow", label: "允许一次" }],
  });
  await expect(host.answerWorkerQuestion(parent, input)).rejects.toThrow();
  expect(received).not.toHaveBeenCalled();
  expect((await snapshot()).session.pendingCount).toBe(1);
});
