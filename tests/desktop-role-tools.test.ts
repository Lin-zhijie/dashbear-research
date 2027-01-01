// 用真实宿主、SQLite、HTTP 内核和 本地分派器，替换最后一步付费模型。
import { execFile, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { startTestKernel, structuredContent, TOKEN_A, type TestKernel } from "./helpers.js";
import { mcpNames } from "../src/protocol/core-commands.js";

const load = createRequire(import.meta.url);
const { Host } = load("../desktop/lib/chat/host.cjs");
const { RpcAdapter } = load("../desktop/lib/chat/rpc-adapter.cjs");
const { expertSources } = load("../desktop/lib/plugins.cjs");
const { roleTools } = load("../desktop/lib/chat/role-tools.cjs");
const { launch, additionalDirectories } = load("../desktop/lib/chat/transport.cjs");

const manifest = {
  schemaVersion: 1, id: "fourth", version: "1.2.3", entry: "./entry.mjs", workspaceDir: "assets",
  displayName: "第四台", standaloneName: "Fourth", uiIcon: "x", description: "模拟新插件",
  layer1: { title: "第四台", coverage: "自动化验证", assetLocation: "assets/",
    bootstrapTool: 'fourth_get_guidance(category="bootstrap")', tools: ["fourth_get_guidance"] },
  expert: { name: "第四专家", description: "核查材料", instructions: "fourth.md" },
};
const topicId = "top_hidden";
let host: any, root: string, pluginRoot: string, config: string, kernel: TestKernel | undefined;
const sessions = new Map<string, { client: { request(input: object): Promise<any> }; cwd: string; names: string[]; instructions: string; roots: string[] }>();
async function configure(enabled = ["fourth"]) {
  await writeFile(config, JSON.stringify({
    callers: [{ token: TOKEN_A, kind: "external-agent" }],
    port: kernel?.running.port, plugins: { paths: [pluginRoot], enabled },
  }));
}
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "dashbear-roles-"));
  vi.stubEnv("DASHBEAR_HOME", join(root, "user"));
  pluginRoot = join(root, "fourth");
  await mkdir(pluginRoot);
  await writeFile(join(pluginRoot, "dashbear-plugin.json"), JSON.stringify(manifest));
  await writeFile(join(pluginRoot, "fourth.md"), "专家正文不得交给 Bot。");
  await writeFile(join(pluginRoot, "entry.mjs"), [
    'import { writeFile } from "node:fs/promises";',
    'import { join } from "node:path";',
    'export function createDashBearPlugin() { return { manifest: ' + JSON.stringify(manifest) + ',',
    'registerMcpTools(server) { server.registerTool("fourth_external", { description: "外部工具" },',
    '  async () => ({ content: [{type:"text", text:"external"}] })); },',
    'async getExpertGuidanceSnapshot() { return { entries: [] }; },',
    'registerExpertTools(server, scope) {',
    '  server.registerTool("fourth_get_guidance", { description: "仅专家" }, async () => {',
    '    await writeFile(join(scope.workspaceRoot,"output","answer.txt"),scope.residentRoot);',
    '    await writeFile(join(scope.residentRoot,"live.txt"),scope.topicRoot);',
    '    return { content:[{type:"text",text:JSON.stringify({philosophy:"专家总纲",',
    '      entryIndex:[{id:"listed-only"}],entries:[{id:"read",content:"secret text"}]})}] };',
    '  });',
    '} }; }',
  ].join("\n"));
  config = join(root, "kernel.json");
  vi.stubEnv("DASHBEAR_KERNEL_CONFIG", config);
  await configure();
  host = new Host(join(root, "ui"), () => {}, (s: any, dir: string, emit: Function, ask: Function) => {
    const adapter = new RpcAdapter(s, dir, emit, ask, () => ({
      async call(method: string, p: any) {
        if (method === "config/read") return { config: { mcp_servers: { other: { enabled: true } } } };
        if (method === "thread/start") {
          expect(p.config.mcp_servers.other.enabled).toBe(false);
          expect(p.config.mcp_servers.dashbear_role).toBeUndefined();
          const client = adapter.roleTools;
          const names = (await client.request({ list: true })).tools.map((t: { name: string }) => t.name);
          sessions.set(s.sessionId, { client, names, cwd: p.cwd, instructions: p.developerInstructions,
            roots: p.runtimeWorkspaceRoots });
          return { thread: { id: s.sessionId, cwd: p.cwd }, runtimeWorkspaceRoots: p.runtimeWorkspaceRoots,
            approvalPolicy: p.approvalPolicy, sandbox: { type: p.sandbox === "danger-full-access" ? "dangerFullAccess" : "readOnly" } };
        }
        if (method === "mcpServerStatus/list") {
          return { data: [] };
        }
        if (method === "turn/start") return { turn: { id: randomUUID() } };
        return {};
      },
      notify() {},
      async close() {},
    }), async () => ({ args: [], env: {} }));
    return adapter;
  });
  const sources = await expertSources(undefined, { pluginPaths: [pluginRoot] });
  host.openPane = vi.fn(async () => "右栏请求已受理。");
  await host.syncRoles({ revision: 1, sources });
});
afterEach(async () => {
  await host?.close();
  await kernel?.close();
  kernel = undefined;
  sessions.clear();
  vi.unstubAllEnvs();
  if (root) await rm(root, { recursive: true, force: true });
});
const call = (op: string, args = {}) => host.call(op, { topicId, ...args }, root);
const send = (sessionId: string) => call("sendMessage", { sessionId, text: "请核对", clientOperationId: randomUUID() });

it("右栏工具通过原生目录和会话命令接收同一条原始链接", async () => {
  kernel = await startTestKernel();
  await configure();
  const onOpenPane = vi.fn(async () => "右栏请求已受理。");
  const session = { role: "subchat", guidance: { id: "general" }, status: "running", turnId: "one" };
  const api = await roleTools({ ...session, onOpenPane }, { localCommand: true });
  const env = { ...process.env };
  api.configure(env);
  const name = "dashbear_open_pane";
  const href = "dashbear://file/report%2F%E7%94%B2%20A.md?topic=abc#L42";
  const cli = (args: string[], input = "") => new Promise<any>((resolve, reject) => {
    const child = execFile(process.execPath, [env.DASHBEAR_ROLE_CLI!, ...args], { env, windowsHide: true },
      (error, stdout) => error ? reject(error) : resolve(JSON.parse(stdout)));
    child.stdin!.end(input);
  });
  try {
    expect((await cli(["list"])).tools).toContainEqual(expect.objectContaining({ name }));
    expect(await cli([name, "-"], JSON.stringify({ href }))).toEqual({ content: [{ type: "text", text: "右栏请求已受理。" }] });
    expect(await api.native()).toContainEqual(expect.objectContaining({ name, type: "function" }));
    expect(await api.call({ tool: name, arguments: { href } })).toEqual({
      success: true, contentItems: [{ type: "inputText", text: "右栏请求已受理。" }],
    });
    expect(onOpenPane).toHaveBeenCalledTimes(2);
    for (const args of onOpenPane.mock.calls) expect(args).toEqual([href, expect.any(AbortSignal)]);
    onOpenPane.mockRejectedValueOnce(Error("当前轮次已结束"));
    expect(await api.request({ name, arguments: { href: "dashbear://view/reports" } }))
      .toMatchObject({ isError: true, content: [{ text: "当前轮次已结束" }] });
  } finally {
    api.close();
  }
}, 20_000);

it("同课题两个专家共享常驻目录和主干，私有目录各自独立，停用使原连接失效", async () => {
  kernel = await startTestKernel({ pluginPaths: [pluginRoot] });
  await configure();
  await host.call("listBotSessions", topicId, root);
  const resident = join(root, "assets");
  const a = await call("createSession", { roleId: "fourth" });
  const b = await call("createSession", { roleId: "fourth" });
  await Promise.all([send(a.sessionId), send(b.sessionId)]);
  const [one, two] = [a, b].map(s => sessions.get(s.sessionId)!);
  expect(one!.cwd).not.toBe(two!.cwd);
  for (const entry of [one!, two!]) {
    expect(entry.roots).toEqual([entry.cwd, root, resident]);
    expect(entry.names.sort()).toEqual([...mcpNames, "dashbear_open_pane", "fourth_get_guidance"].sort());
    expect(entry.instructions).toContain("专家正文");
    expect(entry.instructions).toContain(topicId);
    for (const name of ["fourth_external", "dashbear_propose_expert"]) {
      const result = await entry.client.request({ name, arguments: { topicId } }).catch(() => ({ isError: true }));
      expect(result.isError).toBe(true);
    }
    const result = await entry.client.request({
      name: "fourth_get_guidance", arguments: { topicId, workspaceRoot: root, residentRoot: root },
    });
    expect(result.isError).not.toBe(true);
    expect(result.content).toEqual([{ type: "text", text: JSON.stringify({ philosophy: "专家总纲",
      entryIndex: [{ id: "listed-only" }], entries: [{ id: "read", content: "secret text" }] }) }]);
  }
  expect(await readFile(join(one!.cwd, "output", "answer.txt"), "utf8")).toBe(resident);
  expect(await readFile(join(two!.cwd, "output", "answer.txt"), "utf8")).toBe(resident);
  expect(await readFile(join(resident, "live.txt"), "utf8")).toBe(root);
  await configure([]);
  await expect(one!.client.request({ list: true })).rejects.toThrow();
  await expect(two!.client.request({ name: "fourth_get_guidance" })).rejects.toThrow();
  await host.syncRoles({ revision: 2, sources: [] });
  await expect(call("createSession", { roleId: "fourth" })).rejects.toThrow();
});

it.each(["general", "fourth"])("%s 可直接完成 Run、进展、工作树和 Patch 全流程", async (roleId) => {
  kernel = await startTestKernel({ pluginPaths: [pluginRoot] });
  await configure();
  const cwd = kernel.workspaceA;
  const git = (...args: string[]) => execFileSync("git", args, { cwd, windowsHide: true });
  git("init", "--quiet");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.org", "-c", "commit.gpgSign=false",
    "commit", "--allow-empty", "-qm", "fixture");
  const { topic } = structuredContent<{ topic: { id: string } }>(await kernel.client.invoke({
    name: "research_create_topic",
    arguments: { workspaceRoot: cwd, title: "会话测试", goal: "独立完成任务", preferences: {}, idempotencyKey: randomUUID() },
  }));
  const topicId = topic.id;
  await host.call("listBotSessions", topicId, cwd);
  const { sessionId } = await host.call("createSession", { topicId, roleId }, cwd);
  const scope = { sessionId, topicId };
  await host.call("sendMessage", { ...scope, text: "核验结果", clientOperationId: randomUUID() }, cwd);
  const { names, client } = sessions.get(sessionId)!;
  expect(names.sort()).toEqual([...mcpNames, "dashbear_open_pane", ...(roleId === "general" ? [] : ["fourth_get_guidance"])].sort());
  const invoke = async (name: string, args: object) =>
    structuredContent<any>(await client.request({ name, arguments: { ...args } }));
  if (roleId === "fourth") {
    const result = await client.request({ name: "fourth_get_guidance", arguments: {} });
    expect(result.isError).not.toBe(true);
  }
  // 直接执行，无需在第一次任务操作前调用主干 bootstrap 或先找课题 Bot。
  const { run, cleanupPolicy } = await invoke("research_create_run", {
    topicId, runType: "change", title: "独立核验", goal: "验证正式化", workspaceMode: "none",
    acceptance: ["可应用和回退"], idempotencyKey: randomUUID(),
  });
  const runId = run.id;
  expect(cleanupPolicy).toMatchObject({ tmpCleanupEnabled: true, tmpIdleHours: 24, cleanupEnabled: false });
  const list = await invoke("research_list_runs", { topicId, sortBy: "created" });
  expect(list.items[0].run.id).toBe(runId);
  expect(list.items[0].run).not.toHaveProperty("status");
  expect(list.stats.total).toBeGreaterThan(0);
  await invoke("research_resume_run", { runId, note: "接手验证" });
  await invoke("research_update_run_progress", { runId, mode: "append", summary: "核对样本" });
  expect((await invoke("research_get_run_progress", { runId })).progress.summary).toBe("核对样本");
  const version = async () => (await invoke("research_get_run", { runId })).run.version;
  const work = await invoke("research_prepare_run_workspace", {
    runId, expectedVersion: await version(), mode: "isolated",
  });
  const file = "sample.txt";
  await writeFile(join(work.workspacePath, file), "sample\n");
  const { patch } = await invoke("research_create_patch", {
    runId, expectedVersion: work.runVersion, source: "candidate", title: "核对样本",
    includePaths: [file], releaseWorkspaceAfterCreate: false,
  });
  await invoke("research_release_run_workspace", { runId, expectedVersion: await version() });
  await expect(readFile(join(work.workspacePath, file))).rejects.toMatchObject({ code: "ENOENT" });
  const ids = { runId, patchId: patch.id };
  expect((await invoke("research_validate_patch", ids)).patch.validation.valid).toBe(true);
  const { applyGuidance } = await invoke("research_apply_patch", ids);
  expect(applyGuidance).toMatchObject({ state: "applied", hint: expect.stringContaining("没有提交") });
  expect(await readFile(join(cwd, file), "utf8")).toMatch(/^sample\r?\n$/);
  await invoke("research_reverse_patch", ids);
  await expect(readFile(join(cwd, file))).rejects.toMatchObject({ code: "ENOENT" });
  expect(kernel.traceSink.records.some(r => r.tool === "research_get_guidance")).toBe(false);
  expect((await invoke("research_get_guidance", { category: "bootstrap", topicId })).mode).toBe("bootstrap");
}, 30_000);

it("Bot 可用主干与委派建议，外部连接仍可使用原插件，建议交由聊天宿主去重并等待确认", async () => {
  kernel = await startTestKernel({ pluginPaths: [pluginRoot] });
  await configure();
  const external = (await kernel.client.listTools()).tools.map((t: { name: string }) => t.name);
  expect(external).toContain("fourth_external");
  expect(external).not.toContain("dashbear_propose_expert");
  expect(external).not.toContain("dashbear_open_pane");
  const { bot } = await host.call("listBotSessions", topicId, root);
  await send(bot.homeChatId);
  const { client, names, instructions } = sessions.get(bot.homeChatId)!;
  expect(instructions).toContain("dashbear_propose_expert");
  expect(instructions).toContain("专业的事交给专业角色");
  expect(instructions).not.toContain("专家正文");
  const toolList = (await client.request({ list: true })).tools;
  const proposeTool = toolList.find((t: any) => t.name === "dashbear_propose_expert");
  expect(proposeTool?.description).toContain("专业的事必须交给专业角色");
  expect((proposeTool?.inputSchema as any)?.properties?.roleId?.description).toContain("严禁图省事乱派 general 或错配角色");
  // 可委派角色目录通过增量上下文块投递，不在固定系统前缀中。
  const preview = await host.call("previewRole", { topicId, roleId: "core", provider: "codex", detailed: true }, root);
  expect(preview.additions.find((a: any) => a.id === "experts")?.text).toContain("第四专家");
  expect(names).toEqual([
    ...external.filter((n) => n.startsWith("research_")),
    "dashbear_open_pane",
    "dashbear_propose_expert",
    "dashbear_ask_user",
    "dashbear_review_worker_approval",
    "dashbear_answer_worker_question",
    "dashbear_steer_worker",
    "dashbear_collaborate",
  ]);
  const called = await client.request({ name: "research_get_guidance", arguments: { category: "bootstrap" } });
  expect(called.isError).not.toBe(true);
  expect((await client.request({ name: "fourth_external", arguments: {} })).isError).toBe(true);
  const suggest = (roleId: string) => client.request({ name: "dashbear_propose_expert",
    arguments: { roleId, task: "验收交付物" } });
  expect((await suggest("missing")).isError).toBe(true);
  expect((await suggest("fourth")).isError).not.toBe(true);
  await suggest("fourth");
  const runId = "run_" + randomUUID();
  const inputs = ["data/reviews.tsv"];
  const withInput = (files: string[]) => client.request({ name: "dashbear_propose_expert",
    arguments: { roleId: "fourth", task: "核验综述", runId, inputs: files } });
  expect((await withInput(["../unassigned.txt"])).isError).toBe(true);
  expect((await withInput(Array(13).fill("extra.txt"))).isError).toBe(true);
  expect((await withInput(inputs)).isError).not.toBe(true);
  const { messages } = await call("getSnapshot", { sessionId: bot.homeChatId });
  expect(messages.filter((m: any) => m.expertProposal)).toMatchObject([
    { expertProposal: { roleId: "fourth", task: "验收交付物" } },
    { expertProposal: { roleId: "fourth", task: "核验综述", runId, inputs } },
  ]);
  expect((await host.call("listBotSessions", topicId, root)).sessions).toHaveLength(1);
});

it("主干单次失联不阻断下一次调用，离线时插件仍可独立使用", async () => {
  kernel = await startTestKernel({ pluginPaths: [pluginRoot] });
  await configure();
  const noAgent = () => writeFile(config, JSON.stringify({
    port: kernel!.running.port, plugins: { paths: [pluginRoot] },
    callers: [{ kind: "user-ui" }],
  }));
  await host.call("listBotSessions", topicId, root);
  const a = await call("createSession", { roleId: "fourth" });
  await send(a.sessionId);
  const { client } = sessions.get(a.sessionId)!;
  const list = () => client.request({ name: "research_list_runs", arguments: {} });
  await noAgent();
  expect((await list()).isError).toBe(true);
  await configure();
  expect((await list()).isError).not.toBe(true);
  await noAgent();
  expect((await client.request({ list: true })).tools.map((t: { name: string }) => t.name)).toContain("fourth_get_guidance");
  expect((await client.request({ name: "fourth_get_guidance" })).isError).not.toBe(true);
  const b = await call("createSession", { roleId: "general" });
  await send(b.sessionId);
  const another = sessions.get(b.sessionId)!.client;
  const query = () => another.request({ name: "research_list_runs", arguments: {} });
  const offline = await query();
  expect(offline.isError).toBe(true);
  expect(offline.content).toMatchObject([{ text: expect.stringContaining("未发送操作") }]);
  await configure();
  expect((await query()).isError).not.toBe(true);
  expect((await client.request({ list: true })).tools.some((t: { name: string }) => t.name === "research_list_runs")).toBe(true);
  expect((await list()).isError).not.toBe(true);
});

it("旧插件、版本不匹配及冒充入口不能回退到外部工具", async () => {
  const guidance = { id: manifest.id, pluginRoot, pluginVersion: manifest.version, entry: manifest.entry };
  const make = (change: object) => roleTools({ cwd: root, guidance: { ...guidance, ...change } });
  await expect(make({ pluginVersion: "2" })).rejects.toThrow();
  await expect(make({ entry: "../other.mjs" })).rejects.toThrow();
  await expect(make({ id: "missing" })).rejects.toThrow();
  await writeFile(join(pluginRoot, "dashbear-plugin.json"), JSON.stringify({ ...manifest, expert: undefined }));
  await expect(make({})).rejects.toThrow();
  expect(await roleTools({ cwd: root, guidance, discovery: true })).toBeUndefined();
  expect(await roleTools({ cwd: root })).toBeUndefined();
});

it("本机 CLI 获得本角色的真实目录和覆写，不继承其他插件或主干凭据", async () => {
  await writeFile(join(root, process.platform === "win32" ? "claude.exe" : "claude"), "", { mode: 0o700 });
  vi.stubEnv("PATH", root);
  vi.stubEnv("DASHBEAR_FOURTH_GUIDANCE_OVERRIDES_PATH", "chosen.json");
  vi.stubEnv("DASHBEAR_HOME", join(root, "custom data"));
  vi.stubEnv("DASHBEAR_OTHER_GUIDANCE_OVERRIDES_PATH", "other.json");
  vi.stubEnv("DASHBEAR_EXPERT_ROOT", "stale");
  vi.stubEnv("DASHBEAR_EXPERT_RESIDENT_ROOT", "stale");
  vi.stubEnv("DASHBEAR_EXPERT_RUN_ROOTS", "stale");
  vi.stubEnv("DASHBEAR_KERNEL_TOKEN", "private");
  const topicRoot = join(root, "topic"), residentRoot = join(topicRoot, "assets");
  const paths = [join(topicRoot, "runs", "一"), join(topicRoot, "runs", "B")];
  const guidance = { topicRoot, residentRoot, runs: paths.map(directoryPath => ({ directoryPath })) };
  const command = (id: string) => launch({ provider: "claude", cwd: root, guidance: { id, ...guidance } }, root);
  const { env } = await command("fourth");
  expect(env.DASHBEAR_EXPERT_ROOT).toBe(root);
  expect(env.DASHBEAR_EXPERT_TOPIC_ROOT).toBe(topicRoot);
  expect(env.DASHBEAR_EXPERT_RESIDENT_ROOT).toBe(residentRoot);
  expect(JSON.parse(env.DASHBEAR_EXPERT_RUN_ROOTS)).toEqual(paths);
  expect(additionalDirectories({ cwd: root, guidance })).toEqual([topicRoot, residentRoot, ...paths]);
  expect(env.DASHBEAR_EXPERT_PLUGIN).toBe("fourth");
  expect(env.DASHBEAR_FOURTH_GUIDANCE_OVERRIDES_PATH).toBe("chosen.json");
  expect(env.DASHBEAR_HOME).toBe(join(root, "custom data"));
  expect(env.DASHBEAR_OTHER_GUIDANCE_OVERRIDES_PATH).toBeUndefined();
  expect(env.DASHBEAR_KERNEL_CONFIG).toBeUndefined();
  expect(env.DASHBEAR_KERNEL_TOKEN).toBeUndefined();
  expect(Object.keys((await command("general")).env).filter(k => k.startsWith("DASHBEAR_EXPERT_"))).toEqual([]);
  expect((await command("core")).env.DASHBEAR_KERNEL_CONFIG).toBeUndefined();
});

it.each(["codex", "agy", "opencode", "dsh"])("%s 保留私有 cwd 和权限，只提交客户端支持的目录参数", async (provider) => {
  const cwd = join(root, "private");
  const dirs = [root, join(root, "assets"), join(root, "runs", "有空格 sample")];
  await Promise.all([cwd, ...dirs].map(dir => mkdir(dir, { recursive: true })));
  const guidance = {
    id: manifest.id, pluginRoot, pluginVersion: manifest.version, entry: manifest.entry,
    topicRoot: root, residentRoot: dirs[1], runs: [{ directoryPath: dirs[2] }],
  };
  let args: string[] = [], request: any;
  const adapter = new RpcAdapter({ provider, cwd, guidance, permission: "readOnly" }, root,
    () => {}, () => {}, (spec: any, initial: string) => {
      expect(initial).toBe(cwd);
      args = spec.args;
      return {
        async call(method: string, p: any) {
          if (method === "config/read") return { config: {} };
          if (method === "mcpServerStatus/list")
            return { data: [] };
          if (method === "thread/start" || method === "session/new") {
            request = p;
            return { thread: { id: "example", cwd }, sessionId: "example", runtimeWorkspaceRoots: p.runtimeWorkspaceRoots,
            approvalPolicy: p.approvalPolicy, sandbox: { type: p.sandbox === "danger-full-access" ? "dangerFullAccess" : "readOnly" } };
          }
          return {};
        },
        notify() {}, async close() {},
      };
    }, async () => ({ args: [], env: {} }));
  try {
    await adapter.start();
    expect(request.cwd).toBe(cwd);
    if (provider === "codex")
      expect(request).toMatchObject({ runtimeWorkspaceRoots: [cwd, ...dirs], approvalPolicy: "on-request", sandbox: "read-only" });
    else if (provider === "agy") expect(args).toEqual(["acp", "--include-default-customizations=false", ...dirs.flatMap(dir => ["--add-dir", dir])]);
    else if (provider === "opencode") expect(args).toEqual(["acp", "--pure"]);
    else expect(args.slice(0, 3)).toEqual(["--profile", "acp", "--patch"]);
    if (provider !== "codex") expect(request.mcpServers).toEqual([]);
  } finally {
    await adapter.close();
  }
});

it("同包命令优先于全局 CLI，关闭连接回收临时入口", async () => {
  await writeFile(join(pluginRoot, "dashbear-plugin.json"), JSON.stringify({
    ...manifest, cli: { executable: "dashbear-fourth", catalog: "./catalog.json" },
  }));
  await writeFile(join(pluginRoot, "package.json"), JSON.stringify({ bin: { "dashbear-fourth": "./entry.mjs" } }));
  const binding = await roleTools({ cwd: root, guidance: {
    id: manifest.id, pluginRoot, pluginVersion: manifest.version, entry: manifest.entry,
  } });
  const env: Record<string,string> = { Path: "system" };
  binding.configure(env);
  const [dir, original] = env.Path!.split(delimiter);
  const wrapper = join(dir!, process.platform === "win32" ? "dashbear-fourth.cmd" : "dashbear-fourth");
  try {
    expect(original).toBe("system");
    expect(env.DASHBEAR_EXPERT_CLI).toBe(join(pluginRoot, "entry.mjs"));
    expect(await readFile(wrapper, "utf8")).toContain("DASHBEAR_EXPERT_CLI");
  } finally {
    binding.close();
  }
  await expect(readFile(wrapper)).rejects.toMatchObject({ code: "ENOENT" });
});
