import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
const req = createRequire(import.meta.url);
const { Host } = req("../desktop/lib/chat/host.cjs"),
  { RpcAdapter } = req("../desktop/lib/chat/rpc-adapter.cjs"),
  { ClaudeAdapter } = req("../desktop/lib/chat/claude.cjs");
// 保留真实会话锁、SQLite、回执与协议解析，仅替换外部传输。不向用户账户发出提示词。
describe("服务状态和原连接子任务", () => {
  let dir: string, host: any, scope: any, a: any, packets: any[], responses: any[], goal: any;
  let directory: () => unknown;
  let policyReply: Record<string, unknown>;
  function open() {
    host = new Host(
      dir,
      () => {},
      (s: any, base: string, emit: Function, ask: Function) => {
        const rpc = {
          async call(method: string, p: any) {
            packets.push([method, p]);
            switch (method) {
              case "config/read":
                return { config: {} };
              case "mcpServerStatus/list":
                return { data: [{ name: "dashbear_role", tools: { research_get_guidance: {} } }] };
              case "thread/start":
              case "thread/resume":
                return {
                  thread: { id: "main", cwd: s.cwd }, model: "original",
                  sandbox: { type: p.sandbox === "workspace-write" ? "workspaceWrite" :
                    p.sandbox === "danger-full-access" ? "dangerFullAccess" : "readOnly" },
                  approvalPolicy: p.approvalPolicy,
                  approvalsReviewer: p.approvalsReviewer ?? "user",
                  ...policyReply,
                };
              case "turn/start":
                return { turn: { id: "native-turn" } };
              case "collaborationMode/list":
                return directory();
              case "model/list":
                return { data: [] };
              case "account/rateLimits/read":
                return {
                  rateLimits: { primary: { usedPercent: 75, resetsAt: 2000000000, windowDurationMins: 300 } },
                };
              case "thread/goal/get":
                return { goal };
              case "thread/goal/set":
                return { goal: { ...goal, status: "paused" } };
              default:
                return {};
            }
          },
          notify() {},
          answer(...args: any[]) {
            responses.push(args);
          },
          async close() {},
        };
        const adapter = new RpcAdapter(
          s,
          base,
          emit,
          ask,
          () => rpc,
          async () => ({ args: [], env: {} }),
        );
        if (!s.discovery) a = adapter;
        return adapter;
      },
    );
  }
  const call = (method: string, p = {}) => host.call(method, { ...scope, ...p }, dir);
  const snap = () => call("getSnapshot");
  const send = () => call("sendMessage", { text: "继续核对", clientOperationId: randomUUID() });
  const frame = (method: string, params: any, id?: number) => a.frame({ method, params, id });
  const idle = async () => vi.waitFor(async () => expect((await snap()).session.status).toBe("idle"));
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "chat-service-"));
    directory = () => ({ data: [{ mode: "default" }, { mode: "plan" }] });
    packets = [];
    responses = [];
    policyReply = {};
    open();
    scope = { topicId: "a", sessionId: (await host.call("listBotSessions", "a", dir)).bot.homeChatId };
  });
  afterEach(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });
  it("恢复同一线程时重新指定审批和沙箱，从完全访问切回询问或只读不沿用旧授权", async () => {
    const submit = async (permission: string, threadMethod = "thread/resume") => {
      await call("setOption", { permission });
      packets = [];
      await send();
      const [, thread] = packets.find(([method]) => method === threadMethod);
      const [, turn] = packets.find(([method]) => method === "turn/start");
      frame("turn/completed", { threadId: "main", turn: { id: "native-turn", status: "completed" } });
      await idle();
      return { thread, turn };
    };
    const auto = await submit("autoReview", "thread/start");
    const review = { approvalPolicy: "on-request", approvalsReviewer: "auto_review" };
    expect(auto.thread).toMatchObject({ sandbox: "workspace-write", ...review });
    expect(auto.turn).toMatchObject(review);
    expect(auto.turn).not.toHaveProperty("sandboxPolicy");
    const full = await submit("fullAccess");
    expect(full.thread).toMatchObject({ threadId: "main", sandbox: "danger-full-access", approvalPolicy: "never" });
    expect(full.turn).toMatchObject({ approvalPolicy: "never", sandboxPolicy: { type: "dangerFullAccess" } });
    expect(full.turn).not.toHaveProperty("approvalsReviewer");
    for (const permission of ["default", "readOnly"]) {
      const { thread, turn } = await submit(permission);
      const ask = { approvalPolicy: "on-request", approvalsReviewer: "user" };
      expect(thread).toMatchObject({ threadId: "main", sandbox: "read-only", ...ask });
      expect(turn).toMatchObject({ sandboxPolicy: { type: "readOnly", networkAccess: false }, ...ask });
    }
  });
  it.each([
    ["autoReview", { approvalsReviewer: "user" }],
    ["fullAccess", { sandbox: { type: "workspaceWrite" } }],
    ["default", { approvalsReviewer: "auto_review" }],
    ["readOnly", { sandbox: { type: "dangerFullAccess" } }],
  ] as const)("服务回执与 %s 冲突时不发送正文", async (permission, reply) => {
    policyReply = reply;
    await call("setOption", { permission });
    await expect(send()).rejects.toThrow("未发送消息");
    expect(packets.some(([method]) => method === "turn/start")).toBe(false);
  });
  it("主机将自动审查限制为只读时保留实际沙箱并告知用户", async () => {
    policyReply = { sandbox: { type: "readOnly" } };
    await call("setOption", { permission: "autoReview" });
    await send();
    const [, turn] = packets.find(([method]) => method === "turn/start");
    expect(turn).not.toHaveProperty("sandboxPolicy");
    expect((await snap()).messages.some((m: any) => m.text?.includes("当前沙箱只读"))).toBe(true);
  });
  it("请求批准未传 approvePending 时，热切权限不绕过当前待答审批", async () => {
    await send();
    frame("item/fileChange/requestApproval", { threadId: "main", turnId: "native-turn" }, 8);
    const { request } = (await snap()).messages.at(-1);
    expect(request.options.map((o: any) => o.id)).toEqual(["decline", "accept"]);
    expect(responses).toHaveLength(0);
    await call("setOption", { permission: "fullAccess" });
    expect(responses).toHaveLength(0);
    await call("respond", { requestId: request.requestId, optionId: "accept" });
    expect(responses).toEqual([[8, { decision: "accept" }]]);
  });
  it("临时错误、能力未知和明确失效分开呈现，直到用户清除才允许默认发送", async () => {
    await call("setOption", { workMode: "plan", permission: "readOnly" });
    const other = await call("createSession", { title: "对照" });
    await call("setOption", { sessionId: other.sessionId, workMode: "plan" });
    const opts = () => call("getOptions", { refresh: true });
    expect((await opts()).workModes).toContain("plan");
    directory = () => {
      throw Error("临时失败");
    };
    expect(await opts()).toMatchObject({ modeStatus: "error", workModes: [] });
    directory = () => ({});
    expect(await opts()).toMatchObject({ modeStatus: "unknown", workModes: [] });
    directory = () => ({ data: [] });
    expect(await opts()).toMatchObject({ modeStatus: "known", workModes: [] });
    await expect(send()).rejects.toThrow();
    const reset = { clearWorkMode: "plan" };
    await expect(call("setOption", { ...reset, permission: "default" })).rejects.toThrow();
    await expect(call("setOption", { clearWorkMode: "default" })).rejects.toThrow();
    expect((await snap()).session.workMode).toBe("plan");
    const count = packets.length;
    await call("setOption", reset);
    await expect(call("setOption", reset)).rejects.toThrow();
    expect(packets).toHaveLength(count);
    expect((await call("getSnapshot", { sessionId: other.sessionId })).session.workMode).toBe("plan");
    await host.close();
    open();
    const { session } = await snap();
    expect(session.workMode).toBeUndefined();
    expect(session.permission).toBe("readOnly");
    expect(packets.filter((p) => p[0] === "turn/start")).toHaveLength(0);
    await send();
    const starts = packets.filter((p) => p[0] === "turn/start");
    expect(starts).toHaveLength(1);
    expect(starts[0][1]).not.toHaveProperty("collaborationMode");
    expect(packets.filter((p) => p[0] === "thread/start").at(-1)[1].sandbox).toBe("read-only");
  });
  it("撤销显式模式不触动草稿、批注、附件及暂停的队列", async () => {
    await call("setOption", { workMode: "plan" });
    const { turnId } = await send();
    await expect(call("setOption", { clearWorkMode: "plan" })).rejects.toThrow();
    await call("queueMessage", {
      action: "add",
      clientOperationId: randomUUID(),
      version: 0,
      turnId,
      text: "保留待发项",
    });
    await call("stopTurn", { turnId });
    const { id } = await call("uploadAttachment", {
      name: "观测.csv",
      mime: "text/csv",
      bytes: new Uint8Array([65, 66]),
    });
    const messageId = (await snap()).messages.find((m: any) => m.type === "user").id;
    await call("saveDraft", {
      text: "继续核对原始数据",
      attachmentIds: [id],
      notes: [{ kind: "text", messageId, start: 2, text: "核对", comment: "核对时间" }],
    });
    const before = await snap();
    expect(before.draft.outbox.paused).toBeTruthy();
    expect(before.draft.notes).toHaveLength(1);
    await call("setOption", { clearWorkMode: "plan" });
    expect((await snap()).draft).toEqual(before.draft);
    await host.close();
    open();
    const after = await snap();
    expect(after.draft.outbox.paused).toBeTruthy();
    expect(after.draft.outbox.items).toEqual(before.draft.outbox.items);
    expect(after.draft.notes).toEqual(before.draft.notes);
    expect(after.draft.attachmentIds).toEqual([id]);
    expect(after.session.workMode).toBeUndefined();
    expect(packets.filter((p) => p[0] === "turn/start")).toHaveLength(1);
  });
  it("工作模式须有目录声明，分别核对只读权限、原账户查询和限额中断，不重放", async () => {
    await expect(call("setOption", { workMode: "auto" })).rejects.toThrow();
    await call("setOption", { workMode: "plan", permission: "readOnly" });
    const quota = await call("serviceStatus", { action: "refresh" });
    expect(quota.windows[0].percent).toBe(75);
    expect(packets.some((x) => x[0] === "turn/start")).toBe(false);
    await send();
    expect(packets.find((x) => x[0] === "thread/start")[1].sandbox).toBe("read-only");
    expect(packets.find((x) => x[0] === "turn/start")[1].collaborationMode).toMatchObject({
      mode: "plan",
      settings: { model: "original" },
    });
    frame("account/rateLimits/updated", {
      rateLimits: { primary: { usedPercent: 100, resetsAt: 2000000000 } },
    });
    frame("error", {
      threadId: "main",
      turnId: "native-turn",
      error: { codexErrorInfo: "usageLimitExceeded" },
    });
    await idle();
    await host.close();
    open();
    const x = await snap();
    expect(x.session.serviceLimit.windows[0].reset).toBe(2000000000000);
    expect(x.messages.at(-1).recovery).toBe("quota");
    expect(x.session.workMode).toBe("plan");
    const user = x.messages.find((m: any) => m.type === "user");
    expect((await call("getReceipt", { clientOperationId: user.clientOperationId })).delivery).toBe(
      "unknown",
    );
    expect(packets.filter((x) => x[0] === "turn/start")).toHaveLength(1);
  });
  it.each([
    ["stop", "stopped"],
    ["socket", "disconnect"],
    ["contextWindowExceeded", "context"],
    ["unauthorized", "auth"],
  ])("按原因保存 %s", async (reason, expected) => {
    const { turnId } = await send();
    if (reason === "stop") await call("stopTurn", { turnId });
    else frame("error", { threadId: "main", error: { message: "not a 429 quota", codexErrorInfo: reason } });
    await idle();
    expect((await snap()).messages.at(-1).recovery).toBe(expected);
  });
  it("原生目标只允许核对原线程和版本后暂停，不激活", async () => {
    await send();
    goal = { objective: "核对来源", updatedAt: 10, status: "active" };
    frame("thread/goal/updated", { threadId: "main", goal });
    await expect(call("serviceStatus", { action: "pauseGoal", updatedAt: 9 })).rejects.toThrow();
    await expect(call("serviceStatus", { action: "activate" })).rejects.toThrow();
    await call("serviceStatus", { action: "pauseGoal", updatedAt: 10 });
    expect((await snap()).session.goal.status).toBe("paused");
    expect(packets.filter((x) => x[0] === "thread/goal/set")).toEqual([
      ["thread/goal/set", { threadId: "main", origin: "user", status: "paused" }],
    ]);
  });
  it("仅接收本轮关联的执行者，跨课题、越权、旧轮与过期回答均拒绝", async () => {
    await call("setOption", { permission: "readOnly" });
    const { turnId } = await send();
    const child = { threadId: "child", turnId: "c1", command: "检查文件" };
    const ask = (id: number, source = child) => frame("item/commandExecution/requestApproval", source, id);
    ask(1);
    frame("item/completed", {
      threadId: "main",
      item: {
        id: "collab",
        type: "collabAgentToolCall",
        receiverThreadIds: ["child"],
        agentsStates: { child: { status: "running" } },
      },
    });
    frame("turn/started", { threadId: "child", turn: { id: "c1" } });
    ask(2, { ...child, turnId: "stale" });
    ask(3);
    frame("serverRequest/resolved", { threadId: "main", requestId: 3 });
    expect((await snap()).session.pendingCount).toBe(1);
    expect(responses.map((x) => x[0])).toEqual([1, 2]);
    const { messages } = await snap(),
      row = messages.find((m: any) => m.agent);
    const pending = messages.at(-1).request;
    expect(row.agent.requestId).toBe(pending.requestId);
    expect(pending.agentMessageId).toBe(row.id);
    await expect(call("respond", { requestId: pending.requestId, optionId: "accept" })).rejects.toThrow();
    await expect(
      call("respond", { topicId: "b", requestId: pending.requestId, optionId: "decline" }),
    ).rejects.toThrow();
    await call("respond", { requestId: pending.requestId, optionId: "decline" });
    expect(responses.at(-1)).toEqual([3, { decision: "decline" }]);
    await expect(call("respond", { requestId: pending.requestId, optionId: "decline" })).rejects.toThrow();
    ask(4);
    const id = (await snap()).pendingAnchor;
    frame("serverRequest/resolved", { threadId: "child", requestId: 4 });
    await expect(call("respond", { requestId: id, optionId: "decline" })).rejects.toThrow();
    ask(5);
    const old = (await snap()).pendingAnchor;
    await call("stopTurn", { turnId });
    await host.close();
    open();
    expect((await snap()).messages.find((m: any) => m.agent).agent.status).toBe("unknown");
    expect((await snap()).session.pendingCount).toBe(0);
    await expect(call("respond", { requestId: old, optionId: "decline" })).rejects.toThrow();
  });
  it("Claude 任务停止精确到运行实例，迟到的旧终态不得误撤新请求", async () => {
    await host.close();
    const stopped: string[] = [];
    host = new Host(
      dir,
      () => {},
      (s: any, base: string, emit: Function, ask: Function) => {
        a = new ClaudeAdapter(s, base, emit, ask);
        a.query = {
          async stopTask(id: string) {
            stopped.push(id);
          },
          async interrupt() {},
          close() {},
        };
        return a;
      },
    );
    await call("setOption", { provider: "claude", permission: "default" });
    const { turnId } = await send();
    const task = {
      type: "system",
      subtype: "task_started",
      session_id: "claude-session",
      task_id: "t",
      run_id: "r2",
      is_backgrounded: true,
      task_type: "local_agent",
      tool_use_id: "tool",
      description: "复核图表",
    };
    a.frame({ ...task, run_id: "r1" });
    const obsolete = a.permission("Write", {}, { requestId: "obsolete", agentID: "t" });
    a.frame(task);
    expect((await obsolete).behavior).toBe("deny");
    const cancel = new AbortController();
    const revoked = a.permission("Write", {}, { signal: cancel.signal, requestId: "revoked", agentID: "t" });
    cancel.abort();
    expect((await revoked).behavior).toBe("deny");
    const denied = a.permission("Write", { file_path: "test.csv" }, { requestId: "req", agentID: "t" });
    a.frame({ ...task, run_id: "r1", subtype: "task_notification", status: "completed" });
    expect((await snap()).session.pendingCount).toBe(1);
    const input = { turnId, taskId: "t", agentID: "tool", runId: "r2" };
    await expect(call("stopAgent", { ...input, runId: "r1" })).rejects.toThrow();
    await call("stopAgent", input);
    expect((await denied).behavior).toBe("deny");
    await expect(call("stopAgent", input)).rejects.toThrow();
    expect(stopped).toEqual(["t"]);
    a.frame({ ...task, subtype: "task_notification", status: "stopped" });
    const result = await snap();
    expect(result.messages.find((m: any) => m.agent?.runId === "r2").agent.status).toBe("failed");
    expect(result.session.status).toBe("replying");
  });
  it("按协议区分认证、账单、停止与输出上限，不从消息正文推断", () => {
    const { reason } = req("../desktop/lib/chat/service.cjs");
    expect(reason({ code: -32000 }, "dsh")).toBe("auth");
    expect(reason({ code: -32000 }, "codex")).toBe("disconnect");
    expect(reason({ assistantError: "billing_error" })).toBe("billing");
    expect(reason({ assistantError: "max_output_tokens" })).toBe("output");
    expect(reason({ acpStop: "cancelled" })).toBe("stopped");
    expect(reason({ message: "billing_error" })).toBe("disconnect");
  });
  it("限额窗口与模式必须来自适配器可用的协议", () => {
    const { limits, acpModes } = req("../desktop/lib/chat/service.cjs");
    const data = {
      configOptions: [{ id: "mode", category: "mode", options: [{ value: "default" }, { value: "plan" }] }],
    };
    expect(acpModes(data, "dsh")).toEqual([]);
    expect(acpModes(data, "agy")).toEqual(["default", "plan"]);
    expect(limits("claude", { status: "rejected", resetsAt: 33, utilization: 1 })).toMatchObject({
      blocked: true,
      windows: [{ reset: 33000, percent: 100 }],
    });
    expect(limits("dsh", { status: "rejected" })).toBeUndefined();
  });
  it("OpenCode 仅在声明的根任务下关联请求，取消不产生授权", async () => {
    const frames: any[] = [],
      answer = vi.fn();
    const adapter = new RpcAdapter(
      { provider: "opencode" },
      dir,
      () => {},
      async (input: any) => {
        frames.push(input);
        return { optionId: "__cancel_child" };
      },
    );
    Object.assign(adapter, { active: {}, id: "main", rpc: { answer } });
    const params = {
      sessionId: "child",
      toolCall: { toolCallId: "cmd" },
      options: [{ optionId: "always", name: "永久允许", kind: "allow_always" }],
    };
    adapter.frame({ method: "session/request_permission", params, id: 1 });
    expect(frames).toHaveLength(0);
    adapter.frame({
      method: "_opencode/session/child_update",
      params: {
        rootSessionId: "main",
        parentSessionId: "main",
        childSessionId: "child",
        type: "update",
        update: { sessionUpdate: "tool_call", toolCallId: "cmd", title: "检查" },
      },
    });
    adapter.frame({ method: "session/request_permission", params, id: 2 });
    await vi.waitFor(() => expect(answer).toHaveBeenLastCalledWith(2, { outcome: { outcome: "cancelled" } }));
    expect(frames[0].agentID).toBe("child");
    expect(frames[0].options.map((x: any) => x.id)).toEqual(["__cancel_child"]);
  });
});
