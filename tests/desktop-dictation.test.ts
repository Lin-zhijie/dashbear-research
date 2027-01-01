import { EventEmitter } from "node:events";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, expect, it, vi } from "vitest";

const load = createRequire(import.meta.url);
const { registerChat } = load("../desktop/lib/chat/ipc.cjs");
const { Journal } = load("../desktop/lib/chat/journal.cjs");
const { polishDictation } = load("../desktop/lib/chat/dictation.cjs");
const cli = load("../desktop/lib/chat/memory-cli.cjs");
const transport = load("../desktop/lib/chat/transport.cjs");
const target = { provider: "codex", model: "demo", effort: "high" };
const readDefault = async () => ({ target });
const text = "打士贝啊不对，改第12条，不要提交";
const answer = "DashBear，改第12条，不要提交。";
const input = { enabled: true, text, vocabulary: ["DashBear"] };
const original = { text, polished: false };
const polished = { text: answer, polished: true };

afterEach(() => vi.restoreAllMocks());

it("真实聊天子进程只读原会话 /clear 后最近四条完成正文，忽略附件、草稿、页面、派工和工具", async () => {
  const root = await mkdtemp(join(tmpdir(), "dictation-ipc-"));
  const topicId = "dictation-topic";
  const sender = { isDestroyed: () => false, mainFrame: {}, send: vi.fn() };
  const event = { sender, senderFrame: sender.mainFrame };
  let request!: Function;
  const shutdown = registerChat({ app: { getPath: () => root },
    ipcMain: { handle: (_: string, fn: Function) => { request = fn; } },
  }, () => ({ webContents: sender }), async () => ({ id: topicId, status: "active", workspaceRoot: root }));
  const run = vi.spyOn(cli, "isolatedProposal").mockResolvedValue({ text: answer });
  try {
    await mkdir(join(root, ".dashbear"));
    await writeFile(join(root, ".dashbear", "topic-auth.json"), JSON.stringify({
      protocol: "dashbear-topic-auth/v1", topicId, workspaceRoot: root, status: "active",
      managedBy: "dashbear-research-kernel", nonce: "test", issuedAt: new Date().toISOString(),
    }));
    const journal = new Journal(join(root, "workbench", "chat"), () => {});
    const s = journal.create(topicId, root, "对话", target);
    const short = journal.create(topicId, root, "旁边的对话", target);
    const user = { type: "user", delivery: "completed", text: "无关" };
    const assistant = { type: "assistant", settled: true, text: "无关" };
    try {
      journal.message(short, user);
      journal.message(short, { type: "notice", boundary: true, text: "已清空" });
      journal.message(short, { ...user, text: "新内容" });
      journal.message(s, user);
      journal.message(s, { ...user, text: "第一", quote: "秘密", attachments: ["秘密"], paneLocation: "秘密" });
      journal.message(s, { ...assistant, text: "甲".repeat(600) });
      journal.message(s, { ...user, text: "第二", notes: "秘密", pageText: "秘密" });
      journal.message(s, { ...assistant, text: "答复", phase: "final_answer" });
      for (const msg of [
        { ...user, internalDispatch: true }, { ...user, inherited: true }, { ...user, synthetic: "resume" },
        { ...user, delivery: "stored" }, { type: "tool", text: "秘密" }, { ...assistant, settled: false },
        { ...assistant, phase: "commentary" }, { ...assistant, dispatch: { kind: "work" } },
      ]) journal.message(s, msg);
    } finally {
      journal.db.close();
    }
    const scope = { topicId, sessionId: s.sessionId };
    await expect(request(event, "dictationContext", scope)).rejects.toThrow("入口");
    const agent = await shutdown.readBackgroundAgent();
    await request(event, "configureBackgroundAgent", { version: agent.version, target });
    const before = await request(event, "readHistory", scope);
    await expect(shutdown.polishDictation({ ...input, ...scope })).resolves.toEqual(polished);
    expect(run.mock.calls[0]![0]).toMatchObject({ ...target, effort: "", kind: "dictation" });
    expect(JSON.parse(String(run.mock.calls[0]![2]))).toEqual({ transcript: text, vocabulary: input.vocabulary, recent: [
      { role: "user", text: "第一" }, { role: "assistant", text: "甲".repeat(500) },
      { role: "user", text: "第二" }, { role: "assistant", text: "答复" },
    ] });
    expect(await request(event, "readHistory", scope)).toEqual(before);
    await shutdown.polishDictation({ ...input, topicId, sessionId: short.sessionId });
    expect(JSON.parse(String(run.mock.calls[1]![2])).recent).toEqual([{ role: "user", text: "新内容" }]);
    await expect(shutdown.polishDictation({ ...input, topicId, sessionId: "invalid" })).resolves.toMatchObject(original);
    expect(run).toHaveBeenCalledTimes(2);
  } finally {
    await shutdown();
    await rm(root, { recursive: true, force: true });
  }
});

it("停用、未配置或客户端未知时，不读历史，不替换词库，不尝试其他模型", async () => {
  const deps = { readDefault: vi.fn(async () => ({ target: { provider: "" } })), readContext: vi.fn(), run: vi.fn() };
  const data = { ...input, topicId: "a", sessionId: "b" };
  expect(await polishDictation({ ...data, enabled: false }, deps)).toEqual(original);
  expect(deps.readDefault).not.toHaveBeenCalled();
  expect(await polishDictation(data, deps)).toMatchObject({ ...original, warning: expect.stringContaining("尚未选择") });
  deps.readDefault.mockResolvedValueOnce({ target: { ...target, provider: "unknown" } });
  expect(await polishDictation(data, deps)).toMatchObject({ ...original, warning: expect.any(String) });
  expect(deps.readDefault).toHaveBeenCalledTimes(2);
  expect(deps.readContext).not.toHaveBeenCalled();
  expect(deps.run).not.toHaveBeenCalled();
});

it("每次只读取最新后台 Agent，忽略旧听写入口传来的模型", async () => {
  const readDefault = vi.fn().mockResolvedValueOnce({ target })
    .mockResolvedValueOnce({ target: { provider: "claude", model: "second" } });
  const run = vi.fn().mockResolvedValue({ text: answer });
  const legacy = { ...input, target: { provider: "opencode", model: "ignored" } };
  await polishDictation(legacy, { readDefault, run });
  await polishDictation(legacy, { readDefault, run });
  expect(run.mock.calls.map(([task]) => [task.provider, task.model, task.effort]))
    .toEqual([["codex", "demo", ""], ["claude", "second", ""]]);
});

it("不把 CLI 报错、空答复、越权或异常过长的结果回填为听写", async () => {
  const run = vi.fn().mockRejectedValueOnce(Error("密钥与私有原稿")).mockResolvedValueOnce({ text: " " })
    .mockResolvedValueOnce({ text: answer, tool: "write" }).mockResolvedValueOnce({ text: "长".repeat(1000) });
  for (let i = 0; i < 4; i++) {
    const result = await polishDictation(input, { readDefault, run });
    expect(result).toMatchObject({ ...original, warning: expect.any(String) });
    expect(result.warning).not.toContain("私有");
  }
  expect(run).toHaveBeenCalledTimes(4);
});

it("超时、退出或取消能中断等待，迟到的上下文不再触发推理", async () => {
  const deadline = new AbortController();
  vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
  let complete!: () => void;
  const late = new Promise<void>(resolve => { complete = resolve; });
  const run = vi.fn((_task: { signal: AbortSignal }) => new Promise(() => {}));
  const waiting = polishDictation({ ...input, sessionId: "s", topicId: "t" },
    { readDefault, readContext: () => late, run });
  const closing = new AbortController();
  const running = polishDictation(input, { readDefault, closing: closing.signal, run });
  await Promise.resolve();
  closing.abort();
  expect(await running).toEqual(original);
  deadline.abort();
  expect(await waiting).toMatchObject({ ...original, warning: expect.stringContaining("超时") });
  complete();
  await late;
  expect(run).toHaveBeenCalledTimes(1);
  expect(run.mock.calls[0]![0].signal.aborted).toBe(true);
});

it("Claude 单轮无工具、关闭思考，词库和原稿仅通过 stdin 输入", async () => {
  vi.spyOn(transport, "invocation").mockResolvedValue({ file: "stub" });
  const processes = load("node:child_process");
  let body = "";
  vi.spyOn(processes, "spawn").mockImplementation(() => {
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough() });
    child.stdin.on("data", chunk => { body += chunk.toString(); });
    child.stdin.on("finish", () => {
      child.stdout.end(JSON.stringify({ type: "result", subtype: "success", is_error: false,
        result: JSON.stringify({ text: answer }) }));
      child.emit("close", 0);
    });
    return child;
  });
  expect(await polishDictation(input, {
    readDefault: async () => ({ target: { ...target, provider: "claude" } }),
  })).toEqual(polished);
  const [, args, options] = processes.spawn.mock.calls[0];
  expect(args[args.indexOf("--tools") + 1]).toBe("");
  expect(args[args.indexOf("--max-turns") + 1]).toBe("1");
  expect(args[args.indexOf("--thinking") + 1]).toBe("disabled");
  expect(args[args.indexOf("--effort") + 1]).toBe("low");
  expect(args[args.indexOf("--system-prompt") + 1]).toContain("禁止调用任何工具");
  expect(args).toContain("--no-session-persistence");
  expect(options.env.MAX_THINKING_TOKENS).toBe("0");
  expect(args.join(" ")).not.toContain(text);
  expect(JSON.parse(body)).toEqual({ transcript: text, recent: [], vocabulary: input.vocabulary });
});

it("桌面退出时打断听写，并等临时进程清理完毕再结束", async () => {
  const shutdown = registerChat({ app: { getPath: () => tmpdir() }, ipcMain: { handle() {} } },
    () => null, () => { throw Error("不查课题"); });
  let finish!: () => void;
  let aborted = false;
  vi.spyOn(cli, "isolatedProposal").mockImplementation((task: any) => new Promise<void>(resolve => {
    task.signal.addEventListener("abort", () => { aborted = true; });
    finish = resolve;
  }));
  shutdown.readBackgroundAgent = readDefault;
  const running = shutdown.polishDictation(input);
  await Promise.resolve();
  const stopped = vi.fn();
  const closing = shutdown().then(stopped);
  expect(await running).toEqual(original);
  expect(aborted).toBe(true);
  expect(stopped).not.toHaveBeenCalled();
  finish();
  await closing;
  expect(stopped).toHaveBeenCalledTimes(1);
});

it.each([
  { provider: "codex", choices: ["high", "low", "none"], expected: "none" },
  { provider: "codex", choices: ["high", "low", "minimal"], expected: "minimal" },
  { provider: "codex", choices: ["high", "medium"], expected: "medium" },
  { provider: "codex", choices: [], expected: null },
  { provider: "agy", choices: ["low", "medium", "high", "xhigh"], expected: "low" },
  { provider: "agy", choices: [], expected: null },
  { provider: "mcode", choices: ["high", "medium"], expected: "medium" },
  { provider: "mcode", choices: ["low", "off"], expected: "off" },
  { provider: "dsh", choices: ["high", "off"], expected: "off" },
  { provider: "dsh", choices: ["high", "max"], expected: "high" },
  { provider: "opencode", choices: ["high", "low", "disabled"], expected: "disabled" },
  { provider: "opencode", choices: ["high", "low"], expected: "low" },
  { provider: "opencode", choices: [], expected: null },
])("$provider 只校对一次，优先关闭思考，其次最低档，无档位时用客户端默认值 ($expected)", async ({ provider, choices, expected }) => {
  vi.spyOn(transport, "invocation").mockResolvedValue({ file: "stub", env: { MINIMAX_DATA_DIR: tmpdir() } });
  const calls: { method: string; params: any }[] = [];
  const close = vi.fn(async () => {});
  const json = JSON.stringify({ text: answer });
  const response = provider === "mcode" ? ["```json", json, "```"].join("\n") : json;
  const option = (id: string, currentValue: string, values: string[]) =>
    ({ id, currentValue, options: values.map(value => ({ value })) });
  const effortId = provider === "agy" ? "thought_level" : provider === "mcode" ? "thinkingEffort" : "reasoning_effort";
  const config = (effort: string) => ({ sessionId: "s", configOptions: [
    option("model", "demo", ["demo"]),
    ...(provider === "agy" ? [option("mode", "default", ["default"])] : []),
    ...(provider === "mcode" ? [option("permissionMode", "default", ["default"])] : []),
    ...(choices.length ? [option(effortId, effort, choices)] : []),
  ] });
  vi.spyOn(transport, "connect").mockImplementation((spec: any, cwd: any, frame: any) => {
    if (provider === "codex") expect(spec.args).toContain("features.shell_tool=false");
    if (provider === "agy") expect(spec.args).toEqual(expect.arrayContaining(["--sandbox", "--include-default-customizations=false"]));
    if (provider === "mcode") {
      expect(spec.args).toContain("--no-ptc");
      expect(spec.args[spec.args.indexOf("--system-prompt") + 1]).toContain("仅校对听写稿");
    }
    if (provider === "opencode") {
      expect(JSON.parse(spec.env.OPENCODE_PERMISSION)).toEqual({ "*": "deny" });
      expect(spec.env.OPENCODE_DB).toBe(join(cwd, "dictation.sqlite"));
    }
    const call = async (method: string, params: any) => {
      calls.push({ method, params });
      if (method === "initialize") return { protocolVersion: 1 };
      if (method === "config/read") return { config: { mcp_servers: { sample: {} } } };
      if (method === "thread/start") return {
        model: "demo", thread: { id: "s", ephemeral: true }, isolatedDynamicTools: true,
        approvalPolicy: "never", sandbox: { type: "readOnly", networkAccess: false },
      };
      if (method === "model/list") return { data: [
        { model: "demo", supportedReasoningEfforts: choices.map(reasoningEffort => ({ reasoningEffort })) },
      ] };
      if (method === "turn/start") {
        frame({ method: "item/completed", params: { threadId: "s", turnId: "t", item: { type: "agentMessage", text: response } } });
        frame({ method: "turn/completed", params: { threadId: "s", turn: { id: "t", status: "completed" } } });
        return { turn: { id: "t" } };
      }
      if (method === "session/new") return config("high");
      if (method === "session/set_config_option") return config(params.value);
      if (method !== "session/prompt") throw Error(method);
      frame({ method: "session/update", params: { sessionId: "s",
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: response } } } });
      return { stopReason: "end_turn" };
    };
    return { call, notify: vi.fn(), close };
  });
  const result = await polishDictation(input, {
    readDefault: async () => ({ target: { ...target, provider } }),
  });
  expect(close).toHaveBeenCalledTimes(1);
  const sends = calls.filter(({ method }) => method === "turn/start" || method === "session/prompt");
  expect(result).toEqual(polished);
  expect(sends).toHaveLength(1);
  expect(JSON.stringify(sends)).toContain(text);
  expect(JSON.stringify(calls)).toContain("禁止调用任何工具");
  if (provider === "codex") {
    expect(calls.find(c => c.method === "thread/start")?.params).toMatchObject({
      config: { mcp_servers: { sample: { enabled: false } }, web_search: "disabled" },
      ephemeral: true, isolatedDynamicTools: true, dynamicTools: [], environments: [], sandbox: "read-only",
    });
    expect(sends[0]?.params.effort).toBe(expected ?? undefined);
    expect(sends[0]?.params).toMatchObject({ outputSchema: {
      required: ["text"], additionalProperties: false, properties: { text: { type: "string" } },
    } });
  } else {
    expect(calls.find(c => c.method === "session/new")?.params.mcpServers).toEqual([]);
    const switches = calls.filter(c => c.method === "session/set_config_option");
    expect(switches.map(c => [c.params.configId, c.params.value]))
      .toEqual(expected && expected !== "high" ? [[effortId, expected]] : []);
  }
});

it.each(["success", "tool", "permission", "prose"])("AGY 切换模型后使用新档位，拒绝工具、授权和多余回答 (%s)", async scenario => {
  vi.spyOn(transport, "invocation").mockResolvedValue({ file: "stub" });
  const answerRequest = vi.fn();
  const close = vi.fn(async () => {});
  const config = (model: string, effort: string) => ({ sessionId: "s", configOptions: [
    { id: "mode", currentValue: "default" },
    { id: "model", currentValue: model, options: [{ value: "old" }, { value: "demo" }] },
    { id: "thought_level", currentValue: effort, options: [
      { value: "high" }, { value: model === "old" ? "none" : "low" },
    ] },
  ] });
  const calls: string[] = [];
  vi.spyOn(transport, "connect").mockImplementation((_spec: any, _cwd: any, frame: any) => ({
    close, answer: answerRequest,
    async call(method: string, params: any) {
      calls.push(params.configId ? params.configId + "=" + params.value : method);
      if (method === "initialize") return { protocolVersion: 1 };
      if (method === "session/new") return config("old", "high");
      if (method === "session/set_config_option")
        return params.configId === "model" ? config(params.value, "high") : config("demo", params.value);
      if (method !== "session/prompt") throw Error(method);
      const update = (update: object) => frame({ method: "session/update", params: { sessionId: "s", update } });
      if (scenario === "tool") update({ sessionUpdate: "tool_call" });
      if (scenario === "permission") frame({ method: "session/request_permission", id: 7, params: {} });
      const json = JSON.stringify({ text: answer });
      update({ sessionUpdate: "agent_message_chunk", content: { type: "text",
        text: scenario === "prose" ? "完成\n```json\n" + json + "\n```" : json } });
      return { stopReason: "end_turn" };
    },
  }));
  const result = await polishDictation(input, { readDefault: async () => ({ target: { ...target, provider: "agy" } }) });
  expect(calls).toEqual(["initialize", "session/new", "model=demo", "thought_level=low", "session/prompt"]);
  if (scenario === "success") expect(result).toEqual(polished);
  else expect(result).toMatchObject({ ...original, warning: expect.any(String) });
  if (scenario === "permission") expect(answerRequest).toHaveBeenCalledWith(7, null, expect.objectContaining({ code: -32601 }));
  expect(close).toHaveBeenCalledTimes(1);
});
