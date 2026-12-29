// 只驱动临时 Journal 和协议帧，不启动客户端、真实模型或内核。
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const load = createRequire(import.meta.url);
const { RpcAdapter } = load("../desktop/lib/chat/rpc-adapter.cjs");
const { ClaudeAdapter } = load("../desktop/lib/chat/claude.cjs");
const { Journal } = load("../desktop/lib/chat/journal.cjs");
const { Live } = load("../desktop/lib/chat/live.cjs");
const tick = () => new Promise<void>(resolve => setImmediate(resolve));
const noop = () => {};
const elicitation = "mcpServer/elicitation/request";
const approval = {
  serverName: "dashbear_role", message: "允许提出派工建议？", mode: "form",
  requestedSchema: { type: "object", properties: {} },
  _meta: { codex_approval_kind: "mcp_tool_call", persist: ["session"],
    tool_params: { roleId: "literature", task: "private-data" } },
};
let root: string, journal: any, session: any, live: any, rpc: any;
const replies: any[] = [], frames: any[] = [];
const messages = () => journal.snapshot(session).messages;
const tools = () => messages().filter((m: any) => m.tool).map((m: any) => m.tool);
const frame = (method: string, params: any, id?: number) => rpc.frame({
  id, method, params: { threadId: "thread", turnId: "native", ...params },
});
const finish = async () => {
  frame("turn/completed", { turn: { id: "native", status: "completed", durationMs: 90000 } });
  await tick();
};
beforeEach(async () => {
  root = mkdtempSync(path.join(tmpdir(), "chat-activity-"));
  replies.length = frames.length = 0;
  journal = new Journal(root, (f: any) => frames.push(f));
  session = journal.create("topic", root, "测试", { provider: "codex" }, "home");
  Object.assign(session, { status: "replying", turnId: "turn", deliveryOp: "op" });
  const user = journal.message(session, { type: "user", text: "测试", clientOperationId: "op", delivery: "stored" });
  journal.operation(session, "op", "hash", { messageId: user.id, turnId: session.turnId, delivery: "stored" });
  live = new Live({
    j: journal, dir: root, live: new Map(), advance: noop, pages: { recordOutputs: noop },
    factory(s: any, dir: string, emit: Function, ask: Function) {
      rpc = new RpcAdapter(s, dir, emit, ask);
      rpc.id = "thread";
      rpc.rpc = { call: async () => ({ turn: { id: "native" } }), close: noop,
        answer: (id: number, result: any, error: any) => replies.push({ id, result, error }) };
      return rpc;
    },
  }, session);
  live.start("测试", []);
  await tick();
});
afterEach(async () => {
  await live.close();
  journal.db.close();
  rmSync(root, { recursive: true, force: true });
});

it("Codex 保留公开字段、明确终态、原生耗时和阶段，长输出、旧帧和重放不污染历史", async () => {
  const end = (item: any) => frame("item/completed", { item });
  const start = (item: any) => frame("item/started", { item });
  end({ type: "agentMessage", id: "intro", phase: "commentary", text: "核对" });
  const command = { type: "commandExecution", id: "a", command: "echo ok --token secret-value" };
  start(command);
  end({ ...command, status: "completed", aggregatedOutput: "token=secret-value " + "x".repeat(2500),
    exitCode: 17, durationMs: 42000 });
  start(command);
  end({ ...command, id: "b", status: "declined" });
  end({ ...command, id: "c", exitCode: 0, durationMs: 0, aggregatedOutput: "" });
  end({ type: "webSearch", id: "d", query: "关键词", results: [{ title: "private-data" }] });
  end({ type: "fileChange", id: "e", status: "completed", changes: [
    { path: "paper.md", kind: { type: "update" }, diff: "+标题\n-token=secret-value" },
    { path: "../private-data", diff: "private-data" },
  ] });
  const mcp = { type: "mcpToolCall", id: "f", server: "dashbear_role", tool: "research_get_run",
    arguments: { runId: "run_a", env: "private-data", password: "secret-value" } };
  end({ ...mcp, result: { content: [{ type: "text", text: "已读取" }, { type: "audio", data: "private-data" }] } });
  end({ ...mcp, id: "g", error: { message: "内核连接中断" }, status: "failed" });
  end({ ...mcp, id: "h", status: "failed", error: { message: "user rejected MCP tool call" } });
  end({ ...mcp, id: "i", result: { content: [], structuredContent: { count: 3, _meta: "private-data" } } });
  end({ ...mcp, id: "j", result: { content: [{ type: "text", text: '{"thinking":"private-data"}' }] } });
  start({ ...mcp, id: "k" });
  end({ type: "dynamicToolCall", id: "l", success: false, tool: "query",
    contentItems: [{ type: "inputText", text: "未找到课题" }], durationMs: 3 });
  end({ type: "agentMessage", id: "final", phase: "final_answer", text: "结论" });
  await finish();
  const rows = messages();
  expect(rows.at(-1)).toMatchObject({ phase: "final_answer", settled: true, turnDurationMs: 90000 });
  expect(rows[0]).toMatchObject({ turnDurationMs: 90000 });
  expect(rows[1]).toMatchObject({ phase: "commentary" });
  const list = tools();
  expect(list).toHaveLength(12);
  expect(list[0]).toMatchObject({ input: "echo ok --token ***", status: "failed", exitCode: 17, durationMs: 42000,
    outputState: "truncated" });
  expect(list[0].detail).toHaveLength(2000);
  expect(list[1].status).toBe("declined");
  expect(list[2]).toMatchObject({ outputState: "empty", durationMs: 0, exitCode: 0 });
  expect(list[3]).toMatchObject({ kind: "search", input: "关键词", detail: "共 1 项" });
  expect(list[4]).toMatchObject({ kind: "file", input: "paper.md", diff: expect.stringContaining("+标题") });
  expect(list[5]).toMatchObject({ server: "dashbear_role", input: "runId = run_a", detail: "已读取" });
  expect(list[6].error).toBe("内核连接中断");
  expect(list[7].error).toContain("未获调用许可");
  expect(list[8].detail).toContain("3");
  expect(list[9].outputState).toBe("hidden");
  expect(list[10].status).toBe("unknown");
  expect(list[11]).toMatchObject({ kind: "dynamic", status: "failed", detail: "未找到课题", durationMs: 3 });
  expect(JSON.stringify([rows, frames])).not.toMatch(/secret-value|private-data|user rejected/);
  await live.close();
  journal.db.close();
  journal = new Journal(root, noop);
  expect(journal.snapshot(journal.session(session)).messages).toEqual(rows);
});

it.each(["accept", "decline", "cancel"])("MCP 审批 %s 只接受一次，保留选择，不自动派工", async optionId => {
  frame(elicitation, approval, 1);
  frame(elicitation, approval, 1);
  const request = messages().at(-1).request;
  expect(session.pendingCount).toBe(1);
  expect(request.title).toContain("literature");
  expect(JSON.stringify(request)).not.toContain("private-data");
  expect(request.options.map((o: any) => o.id)).toEqual(["decline", "cancel", "accept"]);
  expect(() => live.answer({ requestId: request.requestId, optionId: "acceptForSession" })).toThrow();
  live.answer({ requestId: request.requestId, optionId });
  await tick();
  frame(elicitation, approval, 1);
  await tick();
  expect(replies).toHaveLength(1);
  expect(replies[0].result).toEqual({ action: optionId, content: null,
    _meta: optionId === "cancel" ? { codex_approval_cancellation_reason: "user" } : null });
  expect(messages().at(-1).request).toMatchObject({ state: "answered",
    decision: request.options.find((o: any) => o.id === optionId).label });
  expect(messages().some((m: any) => m.expertProposal)).toBe(false);
});

it("有聚合结果时不重复分片，只有分片时先合并再脱敏，忽略回放和旧轮分片", async () => {
  for (const id of ["one", "two"]) {
    const item = { type: "commandExecution", id, command: "echo test", status: "inProgress" };
    frame("item/started", { item });
    const part = (delta: string, extra: any = {}) =>
      frame("item/commandExecution/outputDelta", { itemId: id, delta, ...extra });
    part("private-data", { turnId: "old" });
    part("private-data", { _meta: { isReplay: true } });
    part("分片 DASHBEAR_ROLE_K");
    part("EY=private-data\nhttps://example.invalid/?sig=private-data");
    frame("item/completed", { item: {
      ...item, status: "completed", aggregatedOutput: id === "one" ? "最终结果" : null,
    } });
  }
  await finish();
  expect(tools()[0].detail).toBe("最终结果");
  expect(tools()[1].detail).toBe("分片 DASHBEAR_ROLE_KEY=***\nhttps://example.invalid/?sig=***");
  expect(JSON.stringify(frames)).not.toContain("private-data");
});

it("只读模式不放宽一次授权。其他线程不能撤回仍活跃的请求", async () => {
  rpc.session.permission = "readOnly";
  frame(elicitation, approval, 11);
  const request = messages().at(-1).request;
  expect(request.options.map((o: any) => o.id)).toEqual(["decline", "cancel"]);
  frame("serverRequest/resolved", { threadId: "other", requestId: 11 });
  expect(() => live.answer({ requestId: request.requestId, optionId: "accept" })).toThrow();
  live.answer({ requestId: request.requestId, optionId: "decline" });
  await tick();
  expect(replies[0].result.action).toBe("decline");
});

it("读取凭据文件和列举环境变量时，裸值也不能留在工具活动里", async () => {
  frame("item/completed", { item: { id: "env", type: "commandExecution", status: "completed",
    command: "cat .env.local", aggregatedOutput: "private-data" } });
  frame("item/completed", { item: { id: "auth", type: "fileChange", status: "completed",
    changes: [{ path: "auth.json", diff: "+private-data" }] } });
  live.event({ type: "tool", id: "shell", input: "printenv" });
  live.event({ type: "tool", id: "shell", status: "completed", detail: "private-data" });
  await finish();
  expect(tools().map((t: any) => t.outputState)).toEqual(["hidden", "hidden", "hidden"]);
  expect(JSON.stringify(frames)).not.toContain("private-data");
});

it("错线程、旧轮、回放、未知审批不授予权限，撤销与断开不伪造用户选择", async () => {
  frame(elicitation, { ...approval, threadId: "wrong" }, 1);
  frame(elicitation, { ...approval, turnId: "old" }, 2);
  frame(elicitation, { ...approval, _meta: { isReplay: true } }, 3);
  frame(elicitation, { ...approval, mode: "url" }, 4);
  await tick();
  expect(replies.map(r => r.result.action)).toEqual(["cancel", "cancel", "cancel", "cancel"]);
  expect(live.requests.size).toBe(0);
  frame(elicitation, approval, 5);
  const { requestId } = messages().at(-1).request;
  frame("serverRequest/resolved", { requestId: 5 });
  expect(() => live.answer({ requestId, optionId: "accept" })).toThrow();
  frame(elicitation, approval, 6);
  await live.close();
  expect(messages().filter((m: any) => m.request).map((m: any) => [m.request.state, m.request.decision]))
    .toEqual([["expired", undefined], ["expired", undefined]]);
  expect(replies).toHaveLength(4);
});

it("表单只提交声明字段，审批回调超时不返回拒绝", async () => {
  frame(elicitation, { ...approval, _meta: undefined, requestedSchema: { type: "object",
    properties: { size: { type: "integer", title: "数量" } } } }, 7);
  const request = messages().at(-1).request;
  expect(request.kind).toBe("question");
  live.answer({ requestId: request.requestId, answers: { size: ["2"] } });
  await tick();
  expect(replies[0].result).toEqual({ action: "accept", content: { size: 2 } });
  rpc.ask = async () => { throw Error("timeout"); };
  frame(elicitation, approval, 8);
  await tick();
  expect(replies[1].result).toEqual({ action: "cancel", content: null });
  expect(messages().at(-1).text).toContain("审批未完成");
});

it("动态工具绑定当前线程与轮次，重复帧不重复执行，撤销时传播取消信号，不补发结果", async () => {
  const method = "item/tool/call";
  const args = { callId: "call_1", tool: "research_list_runs", arguments: { limit: 3 } };
  const reply = { success: true, contentItems: [{ type: "inputText", text: '{"count":3,"env":"private-data"}' }] };
  const call = vi.fn(async (_p: any, _signal: AbortSignal) => reply);
  rpc.roleTools = { call };
  frame(method, args, 0);
  rpc.nativeTools = true;
  frame(method, { ...args, threadId: "wrong" }, 1);
  frame(method, { ...args, turnId: "past" }, 2);
  frame(method, { ...args, _meta: { isReplay: true } }, 3);
  expect(call).not.toHaveBeenCalled();
  frame(method, args, 4);
  frame(method, args, 4);
  frame(method, args, 5);
  await tick();
  expect(call).toHaveBeenCalledTimes(1);
  expect(replies.filter(r => r.result.success)).toEqual([{ id: 4, result: reply, error: undefined }]);
  frame("item/completed", { item: { type: "dynamicToolCall", ...args, ...reply, id: args.callId,
    status: "completed", durationMs: 18 } });
  expect(tools()).toEqual([expect.objectContaining({ name: args.tool, status: "completed",
    detail: "count = 3", durationMs: 18 })]);
  expect(JSON.stringify(frames)).not.toContain("private-data");
  frame(method, { ...args, callId: "call_2" }, 6);
  frame("serverRequest/resolved", { requestId: 6 });
  expect(call.mock.calls[1]![1].aborted).toBe(true);
  await finish();
  expect(replies.some(r => r.id === 6)).toBe(false);
  expect(tools()[1].status).toBe("unknown");
});

it("真实内核结构按允许字段摘要，不展开课题目录、指导正文和未知返回值", async () => {
  const run = { title: "摘要比对", id: "run_1", lastActivityAt: "2026-12-27", directoryPath: "private-data" };
  const fixtures = [
    { run },
    { topic: { title: "文献", id: "top_a", root: "private-data" } },
    { progress: { summary: "核对完毕", nextSteps: "private-data" } },
    { receipt: { version: 4, runId: "run_1", mirror: { status: "failed", reason: "无法写入" } } },
    { mode: "bootstrap", entryIndex: [{ id: "g1" }], philosophy: "private-data" },
    { items: [{ run }] },
  ];
  fixtures.forEach((value, index) => frame("item/completed", { item: {
    type: "dynamicToolCall", id: "op" + index, status: "completed", tool: "research_test",
    contentItems: [{ type: "inputText", text: JSON.stringify(value) }],
  } }));
  await finish();
  const details = tools().map((t: any) => t.detail);
  expect(details).toEqual([
    expect.stringMatching(/摘要比对.*run_1.*2026-12-27/s), expect.stringMatching(/文献.*top_a/s),
    expect.stringContaining("核对完毕"), expect.stringMatching(/4.*run_1.*无法写入/s),
    expect.stringMatching(/bootstrap.*entryIndex.*1 项/s), expect.stringMatching(/1 项.*摘要比对/s),
  ]);
  expect(JSON.stringify(frames)).not.toContain("private-data");
});

it("Claude 和 ACP 使用相同公开摘要，保留起始帧命令与结束帧结果", async () => {
  const emit = (e: any) => live.event(e);
  const claude = new ClaudeAdapter({ provider: "claude" }, root, emit);
  Object.assign(claude, { active: {}, agentTools: new Set() });
  claude.frame({ type: "assistant", message: { content: [{ type: "tool_use", id: "c", name: "Bash",
    input: { command: "echo hello", env: "private-data" } }] } });
  claude.frame({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "c", is_error: true,
    content: [{ type: "text", text: "命令失败" }, { type: "image", data: "private-data" }] }] } });
  const acp = new RpcAdapter({ provider: "opencode" }, root, emit);
  Object.assign(acp, { active: {}, id: "acp" });
  const update = (u: any) => acp.frame({ method: "session/update", params: {
    sessionId: "acp", update: { toolCallId: "s", ...u },
  } });
  update({ sessionUpdate: "tool_call", kind: "search", title: "检索", rawInput: { query: "银河" } });
  update({ sessionUpdate: "tool_call_update", status: "completed",
    content: [{ type: "content", content: { type: "text", text: "检索成功" } }], rawOutput: "private-data" });
  await finish();
  expect(tools()).toEqual([
    expect.objectContaining({ kind: "command", input: "echo hello", status: "failed", detail: "命令失败" }),
    expect.objectContaining({ name: "检索", kind: "search", input: "银河", status: "completed", detail: "检索成功" }),
  ]);
  expect(JSON.stringify(frames)).not.toContain("private-data");
});

it("新查询的开始参数、结构化失败和补发耗时在同一行留存，重启后可查看", async () => {
  const item = { id: "runs", type: "dynamicToolCall", tool: "research_list_runs" };
  frame("item/started", { item: { ...item, arguments: JSON.stringify({
    topicId: "topic_sample", limit: 5, sortBy: "activity", token: "private-data",
  }) } });
  frame("item/completed", { item: { ...item, success: false, contentItems: [{ type: "inputText",
    text: JSON.stringify({ error: { code: "UNAVAILABLE", message: "无法列出任务", details: {
      reason: "课题已关闭", authorization: "private-data",
    } } }),
  }] } });
  frame("item/completed", { item: { ...item, status: "completed", durationMs: 17 } });
  const expected = expect.objectContaining({
    name: item.tool, durationMs: 17, status: "failed",
    input: "topicId = topic_sample\nlimit = 5\nsortBy = activity",
    detail: expect.stringMatching(/无法列出任务.*UNAVAILABLE.*课题已关闭/s),
  });
  expect(tools()).toEqual([expected]);
  expect(JSON.stringify(frames)).not.toContain("private-data");
  await finish();
  await live.close();
  journal.db.close();
  journal = new Journal(root, noop);
  const s = journal.session(session);
  const snapshot = journal.snapshot(s);
  expect(snapshot.messages.filter((m: any) => m.tool).map((m: any) => m.tool)).toEqual([expected]);
  expect(journal.find(s, "课题已关闭")).toHaveLength(1);
  expect(JSON.stringify(journal.messages(s))).not.toContain("private-data");
});

it("兼容调用同时返回说明和结构化错误时保留两者，协议错误也保留错误码", async () => {
  const item = { id: "a", type: "mcpToolCall", server: "dashbear_role", tool: "research_list_runs" };
  frame("item/completed", { item: { ...item, result: {
    isError: true, content: [{ type: "text", text: "调用未完成" }],
    structuredContent: { error: { code: "MISSING", message: "没有找到课题" }, raw: "private-data" },
  } } });
  frame("item/completed", { item: { ...item, id: "b", error: { code: -1, message: "未连接", data: "private-data" } } });
  await finish();
  expect(tools()[0]).toMatchObject({ status: "failed", detail: expect.stringMatching(/调用未完成.*没有找到课题.*MISSING/s) });
  expect(tools()[1]).toMatchObject({ status: "failed", error: expect.stringMatching(/未连接.*-1/s) });
  expect(JSON.stringify(frames)).not.toContain("private-data");
});

it("手动停止或中断轮次时也会落盘 turnDurationMs，保证界面统一显示用时", async () => {
  frame("item/completed", {
    item: { type: "agentMessage", id: "partial", phase: "commentary", text: "中间汇报" },
  });
  live.startedAt = Date.now() - 12_500;
  await live.close("stopped");
  const rows = messages();
  const userRow = rows.find((m: any) => m.type === "user");
  const answerRow = rows.find((m: any) => m.type === "assistant");
  const noticeRow = rows.find((m: any) => m.type === "notice");
  expect(userRow?.turnDurationMs).toBeGreaterThanOrEqual(12_000);
  expect(answerRow?.turnDurationMs).toBeGreaterThanOrEqual(12_000);
  expect(noticeRow?.turnDurationMs).toBeGreaterThanOrEqual(12_000);
});
