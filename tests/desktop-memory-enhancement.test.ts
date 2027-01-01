import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const load = createRequire(import.meta.url);
const transport = load("../desktop/lib/chat/transport.cjs");
const { runMemoryCli, resetEnhancementSessions } = load("../desktop/lib/chat/memory-cli.cjs");
const { minimumEffort } = load("../desktop/lib/chat/memory-enhancement.cjs");
const turns = [{ id: "T1", user: "约定统一保留原始单位", assistant: "可以再加一个样例", thread: "private" }];
const history = [0, 1, 2].map(n => ({ user: "问题" + n, assistant: "回复" + n, id: "private" }));
const change = { op: "add", ref: "T1", text: "统一保留原始单位。" };
const onSuggestion = vi.fn();
const task = {
  provider: "codex", kind: "enhance", dir: "test", sessionKey: "private-chat", model: "", effort: "high",
  turns, history, items: [{ text: "private" }], addition: "private", onSuggestion,
};
const calls: { method: string; params: any; cwd: string }[] = [];
const close = vi.fn(async () => {});
const answer = vi.fn();
let acpEvent: "permission" | "tool_call" | undefined;
const requests = (method: string) => calls.filter(row => row.method === method);
const suggestions = [
  { kind: "advance", text: '请给个"样例"。' },
  { kind: "verify", text: "核对样例与原表的单位。" },
  { kind: "ask", text: "单位不一致时怎么比较？" },
];
let proposal: { suggestions: unknown; changes: unknown[] };
let usage: number;
let hang: boolean;
let send: (method: string, data: object) => void;
let started: Promise<void>, markStarted: () => void;

beforeEach(() => {
  calls.length = 0;
  usage = 1000;
  hang = false;
  started = new Promise(resolve => { markStarted = resolve; });
  proposal = { suggestions, changes: [change] };
  acpEvent = undefined;
  vi.spyOn(transport, "invocation").mockImplementation(async (provider: unknown) => ({
    file: `fake-${provider}`, env: { MINIMAX_DATA_DIR: tmpdir() },
  }));
  vi.spyOn(transport, "connect").mockImplementation((spec: any, cwd: any, frame: any) => {
    const guard = spec.file === "fake-agy" ? "mode" : spec.file === "fake-mcode" ? "permissionMode" : null;
    const effort = spec.file === "fake-agy" ? "thought_level" : spec.file === "fake-mcode" ? "thinkingEffort" : "reasoning_effort";
    const values: Record<string, string> = { model: "demo", [effort]: "high" };
    const config = () => ({ sessionId: "s", configOptions: [
      ...(guard ? [{ id: guard, currentValue: values[guard] ?? "other" }] : []),
      { id: "model", currentValue: values.model, options: [{ value: "demo" }, { value: "selected" }] },
      { id: effort, currentValue: values[effort], options: [{ value: "high" }, { value: values.model === "demo" ? "off" : "low" }] },
    ] });
    const call = async (method: string, params: any) => {
      calls.push({ method, params, cwd });
      if (method === "initialize") return { protocolVersion: 1 };
      if (method === "config/read") return { config: { mcp_servers: { test: {} } } };
      if (method === "thread/start") {
        expect(spec.args).toContain("features.shell_tool=false");
        return {
          model: "demo", thread: { id: "s", ephemeral: true }, isolatedDynamicTools: true,
          approvalPolicy: "never", sandbox: { type: "readOnly", networkAccess: false },
        };
      }
      if (method === "model/list") return { data: [
        { model: "other", supportedReasoningEfforts: [{ reasoningEffort: "none" }] },
        { model: "demo", supportedReasoningEfforts: [{ reasoningEffort: "high" }, { reasoningEffort: "minimal" }] },
      ] };
      const text = JSON.stringify(proposal);
      if (method === "session/new") return config();
      if (method === "session/set_config_option") {
        values[params.configId] = params.value;
        return config();
      }
      if (method === "session/prompt") {
        if (acpEvent === "permission") frame({ method: "session/request_permission", id: 7, params: { sessionId: "s" } });
        if (acpEvent === "tool_call") frame({ method: "session/update", params: { sessionId: "s", update: { sessionUpdate: "tool_call" } } });
        const response = spec.file === "fake-mcode" ? ["```json", text, "```"].join("\n") : text;
        frame({ method: "session/update", params: { sessionId: "s", update: {
          sessionUpdate: "agent_message_chunk", content: { type: "text", text: response },
        } } });
        return { stopReason: "end_turn" };
      }
      if (method !== "turn/start") throw Error(method);
      markStarted();
      const id = String(calls.length);
      const event = (method: string, data: object) => frame({ method, params: { threadId: "s", turnId: id, ...data } });
      send = event;
      if (hang) return { turn: { id } };
      event("thread/tokenUsage/updated", { tokenUsage: { last: { inputTokens: usage } } });
      event("item/completed", { item: { type: "agentMessage", text } });
      event("turn/completed", { turn: { id, status: "completed" } });
      return { turn: { id } };
    };
    return { call, close, answer, notify: vi.fn() };
  });
});

afterEach(async () => {
  await resetEnhancementSessions();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it("同一聊天只追加当前轮，后台按实际模型选档，隔离其他聊天且不重发记忆", async () => {
  await expect(runMemoryCli(task)).resolves.toEqual([change]);
  expect(onSuggestion).toHaveBeenCalledExactlyOnceWith(suggestions);
  proposal = { suggestions: [], changes: [] };
  await runMemoryCli({ ...task, turns: [{ ...turns[0], id: "T2" }] });
  await runMemoryCli({ ...task, sessionKey: "private-other" });
  const starts = requests("thread/start");
  expect(starts).toHaveLength(2);
  expect(starts[0]!.params).not.toHaveProperty("model");
  expect(starts[0]!.params.config.mcp_servers.test.enabled).toBe(false);
  const sent = requests("turn/start");
  expect(sent).toHaveLength(3);
  expect(sent[0]!.params).toMatchObject({ effort: "minimal", outputSchema: {
    required: ["suggestions", "changes"], additionalProperties: false, properties: {
      suggestions: { type: "array", maxItems: 3, items: {
        required: ["kind", "text"], additionalProperties: false,
        properties: { kind: { enum: ["ask", "advance", "verify"] }, text: { type: "string" } },
      } },
      changes: { items: { properties: { op: { enum: ["add"] } } } },
    },
  } });
  const inputs = sent.map(row => JSON.parse(row.params.input[0].text));
  expect(inputs[0].history).toEqual(history.slice(1).map(({ user, assistant }) => ({ user, assistant })));
  expect(inputs[1]).not.toHaveProperty("history");
  expect(inputs[2]).toEqual(inputs[0]);
  expect(JSON.stringify(inputs)).not.toContain("private");
  expect(onSuggestion).toHaveBeenCalledOnce();
  await resetEnhancementSessions();
  expect(close).toHaveBeenCalledTimes(2);
  expect(starts.some(row => existsSync(row.cwd))).toBe(false);
});

it("超过预算时裁剪并重建，闲置十分钟释放", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  usage = 4080;
  await runMemoryCli(task);
  usage = 1000;
  await runMemoryCli({ ...task, turns: [{ ...turns[0], assistant: "长".repeat(10000) }] });
  const sent = requests("turn/start");
  expect(sent[1]!.cwd).not.toBe(sent[0]!.cwd);
  expect(sent[1]!.params.input[0].text).toContain("中间省略");
  expect(Buffer.byteLength(sent[1]!.params.input[0].text)).toBeLessThan(6144);
  await vi.advanceTimersByTimeAsync(600000);
  expect(close).toHaveBeenCalledTimes(2);
});

it("重置增强时在途轮立即取消且不返回建议", async () => {
  hang = true;
  const result = expect(runMemoryCli(task)).rejects.toThrow("取消");
  await started;
  await resetEnhancementSessions();
  await result;
  expect(onSuggestion).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledOnce();
});

it.each([
  "请继续！", "下一步呢？", "具体追问", "What's next?",
  "不应\n换行", "长".repeat(41), "密码：private", "约定统一保留原始单位？", "问题 2。", "可以再加一个样例", "\u202e反向",
])("丢弃不合规的单条建议，保留正常建议和记忆 %s", async text => {
  proposal.suggestions = [{ kind: "ask", text }, suggestions[0]];
  await expect(runMemoryCli(task)).resolves.toEqual([change]);
  expect(onSuggestion).toHaveBeenCalledExactlyOnceWith(suggestions.slice(0, 1));
});

it("保留优先顺序，忽略重复的方向和近似标点的同句", async () => {
  proposal.suggestions = [suggestions[1], { kind: "verify", text: "检查单位。" },
    { kind: "ask", text: "核对样例与原表的单位？" }];
  await expect(runMemoryCli(task)).resolves.toEqual([change]);
  expect(onSuggestion).toHaveBeenCalledExactlyOnceWith([suggestions[1]]);
});

it("无效结构不影响记忆，错误记忆来源不影响建议", async () => {
  proposal.suggestions = [{ kind: "other", text: "越界" }, { ...suggestions[0], ref: "older" }, null];
  await expect(runMemoryCli(task)).resolves.toEqual([change]);
  expect(onSuggestion).not.toHaveBeenCalled();
  proposal = { suggestions, changes: [{ ...change, ref: "older" }] };
  await expect(runMemoryCli(task)).rejects.toThrow("提案");
  expect(onSuggestion).toHaveBeenCalledExactlyOnceWith(suggestions);
});

async function streaming() {
  hang = true;
  const result = runMemoryCli(task);
  await started;
  await new Promise(resolve => setImmediate(resolve));
  const item = { type: "agentMessage", id: "msg", phase: "final_answer" };
  send("item/started", { item });
  const first = '{"suggestions":[' + JSON.stringify(suggestions[0]);
  send("item/agentMessage/delta", { itemId: "other", delta: first });
  send("item/agentMessage/delta", { itemId: "msg", delta: first.slice(0, -4) });
  expect(onSuggestion).not.toHaveBeenCalled();
  send("item/agentMessage/delta", { itemId: "msg", delta: first.slice(-4) + "," });
  expect(onSuggestion).toHaveBeenCalledExactlyOnceWith(suggestions.slice(0, 1));
  return { result, item };
}

it("完整候选逐条追加，最终答复不重复推送且记忆本地消重", async () => {
  const { result, item } = await streaming();
  send("item/agentMessage/delta", { itemId: "msg", delta: JSON.stringify(suggestions[1]) + "," });
  expect(onSuggestion).toHaveBeenLastCalledWith(suggestions.slice(0, 2));
  send("item/agentMessage/delta", { itemId: "msg", delta: JSON.stringify(suggestions[2]) + '],"changes":[' });
  expect(onSuggestion).toHaveBeenLastCalledWith(suggestions);
  const text = JSON.stringify({ suggestions, changes: [change, { ...change, text: "private" }] });
  send("item/completed", { item: { ...item, text } });
  send("turn/completed", { turn: { id: String(calls.length), status: "completed" } });
  await expect(result).resolves.toEqual([change]);
  expect(onSuggestion).toHaveBeenCalledTimes(3);
});

it("最终答复与预览顺序冲突，撤回建议并保留合法记忆", async () => {
  const { result, item } = await streaming();
  const text = JSON.stringify({ suggestions: suggestions.slice(1), changes: [change] });
  send("item/completed", { item: { ...item, text } });
  send("turn/completed", { turn: { id: String(calls.length), status: "completed" } });
  await expect(result).resolves.toEqual([change]);
  expect(onSuggestion).toHaveBeenLastCalledWith([]);
});

it("预览来自其他消息时，即便文字相同也撤回", async () => {
  const { result, item } = await streaming();
  send("item/completed", { item: { ...item, id: "other", text: JSON.stringify(proposal) } });
  send("turn/completed", { turn: { id: String(calls.length), status: "completed" } });
  await expect(result).resolves.toEqual([change]);
  expect(onSuggestion).toHaveBeenLastCalledWith([]);
});

it("取消在途请求时撤回已展示的建议", async () => {
  const { result } = await streaming();
  const cancelled = expect(result).rejects.toThrow("取消");
  await resetEnhancementSessions();
  await cancelled;
  expect(onSuggestion).toHaveBeenLastCalledWith([]);
});

it("已展示后出现工具操作撤回候选，并丢弃该临时会话", async () => {
  const { result } = await streaming();
  send("item/started", { item: { type: "commandExecution" } });
  await expect(result).rejects.toThrow("未授权");
  expect(onSuggestion).toHaveBeenLastCalledWith([]);
  expect(close).toHaveBeenCalledOnce();
});

it.each(["dsh", "opencode"])("%s 只选当前模型声明的关闭档，用后即释放", async provider => {
  await expect(runMemoryCli({ ...task, provider })).resolves.toEqual([change]);
  expect(requests("session/set_config_option")[0]!.params.value).toBe("off");
  expect(requests("session/prompt")).toHaveLength(1);
  expect(close).toHaveBeenCalledOnce();
});

for (const [provider, guard, effort] of [["agy", "mode", "thought_level"], ["mcode", "permissionMode", "thinkingEffort"]] as const) {
  it.each(["", "selected"])(`${provider} 使用默认权限和模型「%s」一次返回建议与记忆`, async model => {
    await expect(runMemoryCli({ ...task, provider, model })).resolves.toEqual([change]);
    expect(onSuggestion).toHaveBeenCalledExactlyOnceWith(suggestions);
    const { args } = vi.mocked(transport.connect).mock.calls[0]![0];
    if (provider === "agy") expect(args).toEqual(expect.arrayContaining(["--sandbox", "--include-default-customizations=false"]));
    else {
      expect(args).toContain("--no-ptc");
      expect(args[args.indexOf("--system-prompt") + 1]).toMatch(/建议.*记忆.*禁止使用任何工具/);
    }
    expect(requests("session/new")[0]!.params.mcpServers).toEqual([]);
    expect(requests("session/set_config_option").map(({ params }) => [params.configId, params.value])).toEqual([
      [guard, "default"], ...(model ? [["model", model]] : []), [effort, model ? "low" : "off"],
    ]);
    expect(requests("session/prompt")).toHaveLength(1);
    expect(close).toHaveBeenCalledOnce();
  });

  it.each(["permission", "tool_call"] as const)(`${provider} 遇到 %s 时拒绝本轮建议与记忆`, async event => {
    acpEvent = event;
    await expect(runMemoryCli({ ...task, provider })).rejects.toThrow(/权限|工具/);
    if (event === "permission") expect(answer).toHaveBeenCalledWith(7, null, expect.objectContaining({ code: -32601 }));
    expect(requests("session/prompt")).toHaveLength(1);
    expect(onSuggestion).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledOnce();
  });
}

it("只从已声明的档位中选择最低推理强度", () => {
  expect(minimumEffort([])).toBeUndefined();
  expect(minimumEffort(["high", "low", "none"])).toBe("none");
  expect(minimumEffort(["high", "medium"])).toBe("medium");
});

it("只回收被清空的课题，另一课题的独立临时上下文仍可追加", async () => {
  const other = { ...task, sessionKey: "other-chat", scope: "other" };
  await runMemoryCli({ ...task, scope: "first" });
  await runMemoryCli(other);
  await resetEnhancementSessions("first");
  expect(close).toHaveBeenCalledTimes(1);
  await runMemoryCli(other);
  expect(requests("thread/start")).toHaveLength(2);
  expect(JSON.parse(requests("turn/start").at(-1)!.params.input[0].text)).not.toHaveProperty("history");
  await runMemoryCli({ ...task, scope: "first" });
  expect(requests("thread/start")).toHaveLength(3);
});
