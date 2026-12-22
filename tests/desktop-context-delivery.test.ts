import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { createRequire } from "node:module";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { expect, it, vi } from "vitest";
import { startTestKernel, TOKEN_A } from "./helpers.js";

const load = createRequire(import.meta.url);
const { RpcAdapter } = load("../desktop/lib/chat/rpc-adapter.cjs");
const { ClaudeAdapter } = load("../desktop/lib/chat/claude.cjs");
const { claudeOptions, instructions } = load("../desktop/lib/chat/bot-context.cjs");
const { roleTools } = load("../desktop/lib/chat/role-tools.cjs");

function fixture(provider: string) {
  return {
    provider, role: "home", cwd: process.cwd(), turnId: "first", status: "running",
    guidance: { id: "core", instructions: "本次角色原文" },
  };
}
const image = { name: "样图", image: true, mime: "image/png", path: join(tmpdir(), "test.png"), data: "binary-secret" };

it("Codex 收到实际指令与最终输入。插话只在原生回执匹配时确认", async () => {
  const session = fixture("codex");
  const a = new RpcAdapter(session, "", vi.fn(), vi.fn());
  a.rpc = { call: vi.fn(async (method: string) => {
    if (method === "thread/start") return { thread: { id: "thread" } };
    if (method === "turn/start") return { turn: { id: "native" } };
    if (method === "turn/steer") return { turnId: "native" };
    return { data: [] };
  }) };
  a.mcpServers = [];
  await a.start();
  expect(a.rpc.call).toHaveBeenCalledWith("thread/start", expect.objectContaining({
    developerInstructions: instructions(session),
  }));
  a.labels = { 助手: "测试" };
  const text = "引用会话消息：\n> 旧消息\n\n用户提问\n本机附件 资料";
  const done = a.send(text, [image]);
  await vi.waitFor(() => expect(a.canSteer()).toBe(true));
  const raw = a.rpc.call.mock.calls.find(([method]: string[]) => method === "turn/start")[1].input;
  expect(raw).toEqual([
    { type: "text", text: expect.stringContaining("测试") },
    { type: "text", text }, { type: "localImage", path: image.path },
  ]);
  await a.steer("补充问题", [], "msg");
  expect(a.rpc.call.mock.calls.at(-1)[1]).toMatchObject({ expectedTurnId: "native", input: [{ text: "补充问题" }] });
  a.rpc.call.mockResolvedValueOnce({ turnId: "wrong" });
  await expect(a.steer("错误轮次", [], "msg2")).rejects.toThrow();
  a.active.resolve();
  await done;
});

it("Codex 传递原生调用错误，按协议返回表单与权限选择", async () => {
  const session = fixture("codex");
  const a = new RpcAdapter(session, "", vi.fn(), async () => ({
    answers: { q: ["公开回答"], private: ["private-secret"] }, optionId: "decline",
  }));
  a.rpc = { call: vi.fn(async () => { throw Error("raw-secret"); }), answer: vi.fn() };
  await expect(a.start()).rejects.toThrow("raw-secret");
  a.id = "thread";
  await expect(a.send("本轮", [])).rejects.toThrow("raw-secret");
  a.active = {};
  a.frame({ id: 1, method: "item/tool/requestUserInput", params: {
    threadId: a.id, questions: [{ id: "q", question: "选择" }, { id: "private", question: "敏感", isSecret: true }],
  } });
  a.frame({ id: 2, method: "item/commandExecution/requestApproval", params: {
    threadId: a.id, command: "command-secret",
  } });
  await vi.waitFor(() => expect(a.rpc.answer).toHaveBeenCalledTimes(2));
  expect(JSON.stringify(a.rpc.answer.mock.calls)).toMatch(/公开回答.*private-secret/);
});

it.each(["agy", "dsh", "opencode"])("%s 保留 ACP 原始拼接与压缩后重发，普通轮不重复", async provider => {
  const session = fixture(provider);
  const a = new RpcAdapter(session, "", vi.fn(), vi.fn());
  a.id = "session";
  a.caps = {};
  a.labels = { 课题: "测试标签" };
  a.rpc = { call: vi.fn(async () => ({ stopReason: "end_turn" })) };
  await a.send("正文", [image]);
  const prompt = (n: number) => a.rpc.call.mock.calls[n][1].prompt;
  expect(prompt(0)[0].text).toContain(instructions(session));
  expect(prompt(0)[1].text).toContain("测试标签");
  expect(prompt(0)[2].text).toBe("正文");
  expect(prompt(0)[3].text).toContain("附件 样图 file:");
  await a.send("第二轮", []);
  expect(prompt(1)).toEqual([{ type: "text", text: "第二轮" }]);
  a.active = {};
  a.frame({ method: "session/update", params: { sessionId: a.id, update: { sessionUpdate: "compaction_update" } } });
  await a.send("/compact", []);
  expect(prompt(2)).toEqual([{ type: "text", text: "/compact" }]);
  a.caps.promptCapabilities = { image: true };
  await a.send("恢复", [image]);
  expect(prompt(3)[0].text).toContain(instructions(session));
  expect(prompt(3)[1].text).toContain("测试标签");
  expect(prompt(3)[2].text).toBe("恢复");
  expect(prompt(3)[3]).toEqual({ type: "image", mimeType: image.mime, data: image.data });
  a.rpc.call.mockRejectedValueOnce(Error("raw-error-secret"));
  await expect(a.send("未确认", [])).rejects.toThrow();
});

it("Claude SDK 收到角色、原生核查员、输入和回答", async () => {
  const session = fixture("claude");
  const options = claudeOptions(session);
  expect(options.systemPrompt.append).toBe(instructions(session));
  expect(options.agents["dashbear-reviewer"].prompt).toBeTruthy();
  const a = new ClaudeAdapter(session, "", vi.fn(), async () => ({ answers: { 0: ["A"] } }));
  a.query = {};
  a.labels = { 课题: "标签" };
  const done = a.send("问题", [image]);
  const stream = a.inputs();
  const frame = (await stream.next()).value;
  expect(frame.message.content[1].source.data).toBe(image.data);
  expect(frame.message.content[0].text).toContain("标签");
  expect(frame.message.content[2].text).toBe("问题");
  const decision = await a.permission("AskUserQuestion", {
    questions: [{ question: "选择", options: [{ label: "A" }] }], auth: "hidden-secret",
  }, {});
  expect(decision.updatedInput.answers).toEqual({ 选择: "A" });
  a.active.resolve();
  await done;
  await stream.return();
});

it("真实角色管道返回目录、指导内容和异步协作结果", async () => {
  const base = await mkdtemp(join(tmpdir(), "dashbear-context-"));
  const kernel = await startTestKernel();
  const client = new Client({ name: "context-fixture", version: "1" });
  const session = fixture("codex");
  let complete!: (value: object) => void;
  const onPageCollaboration = vi.fn(() => new Promise<object>(resolve => { complete = resolve; }));
  const binding = await roleTools(Object.assign(session, { onPageCollaboration }));
  try {
    const config = join(base, "kernel.json");
    await writeFile(config, JSON.stringify({ callers: [{ token: TOKEN_A, kind: "external-agent" }], port: kernel.running.port }));
    vi.stubEnv("DASHBEAR_KERNEL_CONFIG", config);
    await client.connect(new StdioClientTransport(binding.servers.dashbear_role));
    const { tools } = await client.listTools();
    const names = tools.map(t => t.name);
    expect(binding.ready(names)).toBe(true);
    expect(tools).toContainEqual(expect.objectContaining({
      name: "dashbear_collaborate", inputSchema: expect.any(Object), description: expect.any(String),
    }));
    const guide = await client.callTool({ name: "research_get_guidance", arguments: { category: "bootstrap" } });
    expect(JSON.stringify(guide.content)).toContain("philosophy");
    const pending = client.callTool({ name: "dashbear_collaborate", arguments: { action: "lookup" } });
    await vi.waitFor(() => expect(onPageCollaboration).toHaveBeenCalled());
    complete({ result: "真实回执" });
    const result = await pending;
    expect(result.content).toEqual([{ type: "text", text: JSON.stringify({ result: "真实回执" }) }]);
    const responses = JSON.stringify({ tools, guide, result });
    expect(responses).not.toContain(TOKEN_A);
    expect(responses).not.toContain(binding.servers.dashbear_role.env.DASHBEAR_ROLE_KEY);
  } finally {
    await client.close();
    binding.close();
    await kernel.close();
    vi.unstubAllEnvs();
    await rm(base, { recursive: true, force: true });
  }
});
