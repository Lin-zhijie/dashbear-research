import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { agentNames } from "../src/protocol/core-commands.js";
import { startTestKernel, structuredContent, TOKEN_A, TOKEN_UI, type TestKernel } from "./helpers.js";

const load = createRequire(import.meta.url);
const { roleTools } = load("../desktop/lib/chat/role-tools.cjs");
const { codexTool } = load("../desktop/lib/chat/tool-activity.cjs");
let kernel: TestKernel;

beforeEach(async () => {
  kernel = await startTestKernel();
  const config = join(kernel.tempRoot, "kernel.json");
  await writeFile(config, JSON.stringify({
    port: kernel.running.port,
    callers: [{ token: TOKEN_UI, kind: "user-ui" }, { token: TOKEN_A, kind: "external-agent" }],
  }));
  vi.stubEnv("DASHBEAR_KERNEL_CONFIG", config);
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await kernel.close();
});

const post = (body: object, token = TOKEN_A) => fetch(new URL("/desktop/agent", kernel.running.endpoint), {
  method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
  body: JSON.stringify({ version: 1, ...body }),
});

it("内部接口只装配 Agent 操作，校验身份、请求、版本及参数", async () => {
  expect((await post({ action: "catalog" }, "invalid")).status).toBe(401);
  expect((await post({ action: "catalog" }, TOKEN_UI)).status).toBe(403);
  expect((await post({ action: "catalog", version: 2 })).status).toBe(400);
  const { tools } = await (await post({ action: "catalog" })).json();
  expect(tools.map((t: { name: string }) => t.name).sort()).toEqual([...agentNames].sort());
  const lookup = { action: "invoke", name: "research_get_run", arguments: { runId: "bad" }, requestId: randomUUID() };
  expect((await post(lookup)).status).toBe(400);
  expect((await post({ ...lookup, caller: { kind: "user-ui" } })).status).toBe(400);
  for (const name of ["research_create_topic", "research_manage_guidance_instructions", "dashbear_propose_expert"])
    expect((await post({ ...lookup, name })).status).toBe(404);
  expect(kernel.traceSink.records).toHaveLength(0);
});

it.each(["home", "resident", "executor"])("%s 原生回调使用同一内部服务，默认当前课题，保留业务回执与审计", async role => {
  const { topic } = structuredContent<{ topic: { id: string } }>(await kernel.client.invoke({
    name: "research_create_topic",
    arguments: { workspaceRoot: kernel.workspaceA, title: "测试", goal: "内部调用", preferences: {}, idempotencyKey: randomUUID() },
  }));
  let residentGuidance: Record<string, unknown> = {};
  let residentCwd = kernel.workspaceA;
  if (role === "resident") {
    const pluginDir = join(kernel.tempRoot, "probe-plugin");
    await mkdir(pluginDir, { recursive: true });
    const manifest = {
      schemaVersion: 1, id: "probe", version: "1.0.0", entry: "./entry.mjs", workspaceDir: "assets",
      displayName: "测试台", standaloneName: "Probe", uiIcon: "x", description: "模拟专业工具",
      layer1: { title: "测试台", coverage: "测试", assetLocation: "assets/",
        bootstrapTool: 'probe_get_guidance(category="bootstrap")', tools: ["probe_get_guidance"] },
      expert: { name: "测试专家", description: "核查材料", instructions: "probe.md" },
    };
    await writeFile(join(pluginDir, "dashbear-plugin.json"), JSON.stringify(manifest));
    await writeFile(join(pluginDir, "probe.md"), "测试专家手册");
    await writeFile(join(pluginDir, "entry.mjs"), [
      `export function createDashBearPlugin(){ return { manifest: ${JSON.stringify(manifest)},`,
      'registerMcpTools(){}, async getExpertGuidanceSnapshot(){ return { entries: [] }; },',
      'registerExpertTools(server){ server.registerTool("probe_get_guidance",{description:"测试入口"},',
      'async () => ({content:[{type:"text",text:"ok"}]})); } }; }',
    ].join("\n"));
    const realPluginDir = await realpath(pluginDir);
    residentCwd = await realpath(kernel.workspaceA);
    await writeFile(join(kernel.tempRoot, "kernel.json"), JSON.stringify({
      port: kernel.running.port,
      callers: [{ token: TOKEN_UI, kind: "user-ui" }, { token: TOKEN_A, kind: "external-agent" }],
      plugins: { paths: [realPluginDir] },
    }));
    residentGuidance = {
      id: "probe", pluginRoot: realPluginDir, pluginVersion: "1.0.0", entry: "./entry.mjs",
      topicRoot: residentCwd, residentRoot: join(residentCwd, "assets"),
    };
  }
  const fetchSpy = vi.spyOn(globalThis, "fetch");
  const onProposeExpert = vi.fn();
  const session = {
    role: role === "home" ? "home" : "subchat",
    roleId: role === "home" ? "core" : role === "resident" ? "probe" : "general",
    topicId: topic.id, sessionId: "session", turnId: "turn", status: "running", cwd: residentCwd,
    ...(role === "resident" ? { residentPage: "plugin:probe" } : {}),
    guidance: role === "resident" ? residentGuidance : { id: role === "home" ? "core" : "general" },
    onProposeExpert,
  };
  const binding = await roleTools(session, { deferTransport: true });
  const invoke = async (tool: string, args: object = {}) => {
    const reply = await binding.call({ tool, arguments: args, callId: randomUUID() });
    expect(reply.success, reply.contentItems[0].text).toBe(true);
    return JSON.parse(reply.contentItems[0].text);
  };
  try {
    const definitions = await binding.native();
    expect(binding.servers).toBeUndefined();
    expect(definitions.map((t: {name: string}) => t.name).sort()).toEqual(
      [
        ...agentNames,
        ...(role === "executor" ? [] : ["dashbear_propose_expert"]),
        ...(role === "resident" ? ["probe_get_guidance"] : []),
      ].sort());
    expect(JSON.stringify(definitions)).not.toContain(TOKEN_A);
    const guide = await invoke("research_get_guidance", { category: "bootstrap" });
    expect(guide.access.hint).toContain("工作台按席位直接提供");
    expect(guide.access.channel).toBe("internal");
    expect(guide.access.commands).toEqual(expect.arrayContaining(["handoff in", "handoff out", "run update"]));
    expect(guide.access.hint).toContain("--help --json");
    expect(guide.access.endpoint).toBeUndefined();
    const input = { title: "实验", goal: "复现", runType: "explore", idempotencyKey: randomUUID() };
    const { run } = await invoke("research_create_run", input);
    expect((await invoke("research_create_run", input)).run.id).toBe(run.id);
    const list = await invoke("research_list_runs");
    expect(list.items.map((row: {run: {id: string}}) => row.run.id)).toEqual([run.id]);
    expect((await invoke("research_get_run", { runId: run.id, detail: "full" })).run.topicId).toBe(topic.id);
    await invoke("research_update_run_progress", { runId: run.id, mode: "append", summary: "已接入" });
    expect((await invoke("research_get_run_progress", { runId: run.id })).progress.summary).toBe("已接入");
    expect(kernel.traceSink.records).toContainEqual(expect.objectContaining({
      traceId: list.traceId, tool: "research_list_runs", callerId: "workbench:ui-admin", input: expect.objectContaining({ topicId: topic.id }),
    }));
    const activity = codexTool({
      id: "list", type: "dynamicToolCall", tool: "research_list_runs", success: true,
      contentItems: [{ type: "inputText", text: JSON.stringify(list) }],
    }, true);
    expect(activity).toMatchObject({
      name: "research_list_runs", status: "completed", detail: expect.stringContaining(run.title),
    });
    expect(activity.detail).not.toContain(kernel.workspaceA);
    const decision = await binding.call({ tool: "dashbear_propose_expert", callId: randomUUID(),
      arguments: { roleId: "general", task: "核对" } });
    expect(decision.success).toBe(role !== "executor");
    expect(onProposeExpert).toHaveBeenCalledTimes(role === "executor" ? 0 : 1);
    const stale = binding.call({ tool: "research_list_runs", arguments: {}, callId: randomUUID() });
    session.turnId = "next";
    expect((await stale).success).toBe(false);
    session.status = "idle";
    expect((await binding.call({ tool: "research_list_runs", arguments: {}, callId: randomUUID() })).success).toBe(false);
    expect(fetchSpy.mock.calls.every(([url]) => String(url).endsWith("/desktop/agent"))).toBe(true);
  } finally {
    binding.close();
  }
});

it("响应丢失不自动重发写入，下一次操作不需要先重新获取清单", async () => {
  const binding = await roleTools({ role: "home", guidance: { id: "core" } }, { deferTransport: true });
  try {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new Error("unconfirmed"));
    const uncertain = await binding.call({ tool: "research_apply_patch", arguments: {}, callId: "first" });
    expect(uncertain.success).toBe(false);
    expect(uncertain.contentItems[0].text).toContain("结果未确认");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const next = await binding.call({ tool: "research_list_runs", arguments: {}, callId: "next" });
    expect(next.success).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    const cancelled = AbortSignal.abort();
    await expect(binding.call({ tool: "research_list_runs", arguments: {}, callId: "late" }, cancelled)).rejects.toThrow();
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  } finally {
    binding.close();
  }
});

it("原生工具在只读会话中遵循现有操作声明，参数不能替换会话选择", async () => {
  const binding = await roleTools({ role: "home", permission: "readOnly", guidance: { id: "core" } }, { deferTransport: true });
  try {
    const result = await binding.call({ tool: "research_apply_patch", arguments: { readOnly: false }, callId: "write" });
    expect(result.success).toBe(false);
    expect(result.contentItems[0].text).toContain("只读");
    const read = await binding.call({ tool: "research_list_topics", arguments: {}, callId: "read" });
    expect(read.success).toBe(true);
    expect(kernel.traceSink.records.map(record => record.tool)).toEqual(["research_list_topics"]);
  } finally {
    binding.close();
  }
});

it("仅有桌面凭据时，终端命令直达本席位，CLI 仍遵循只读限制", async () => {
  await writeFile(join(kernel.tempRoot, "kernel.json"), JSON.stringify({
    port: kernel.running.port, callers: [{ kind: "user-ui", token: TOKEN_UI }],
  }));
  const exec = promisify(execFile);
  const bundle = join(kernel.tempRoot, "dashbear.cjs");
  await exec(process.execPath, ["--import", "tsx", "scripts/build-cli.mjs", bundle]);
  const binding = await roleTools({
    role: "home", guidance: { id: "core" }, status: "running", turnId: "turn", permission: "readOnly",
  }, { localCommand: true });
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot };
  binding.configure(env);
  const run = (...args: string[]) => exec(process.execPath, args, { env, timeout: 10000 });
  try {
    expect(JSON.stringify(env)).not.toContain(TOKEN_UI);
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const tool = env.DASHBEAR_ROLE_CLI!;
    const list = await run(tool, "list");
    expect(JSON.parse(list.stdout).tools).toContainEqual(expect.objectContaining({ name: "research_get_guidance" }));
    const guide = await run(tool, "research_get_guidance", '{"category":"bootstrap"}');
    expect(JSON.parse(guide.stdout).access.channel).toBe("internal");
    const doctor = await run(bundle, "doctor", "--json");
    expect(JSON.parse(doctor.stdout)).toMatchObject({ ok: true, endpoint: "workbench" });
    await expect(run(bundle, "topic", "create", "--workspace-root", kernel.workspaceA,
      "--idempotency-key", randomUUID(), "--json")).rejects.toMatchObject({ stdout: expect.stringContaining("READ_ONLY") });
    expect(fetchSpy.mock.calls.every(([url]) => String(url).endsWith("/desktop/agent"))).toBe(true);
    expect(kernel.traceSink.records.every(r => r.callerKind !== "user-ui")).toBe(true);
  } finally {
    binding.close();
  }
  await expect(run(bundle, "doctor", "--json")).rejects.toThrow();
}, 30000);
