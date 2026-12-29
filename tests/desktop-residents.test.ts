// 宿主和持久化、MCP 通道与角色装配使用真实实现。只替换模型和页面讨论回调。
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { startTestKernel, TOKEN_A } from "./helpers.js";
import { filterSubchats, globalSession } from "../desktop/renderer-src/views/sessions/logic.js";

const load = createRequire(import.meta.url);
const { Host } = load("../desktop/lib/chat/host.cjs");
const { RpcAdapter } = load("../desktop/lib/chat/rpc-adapter.cjs");
const { roleTools } = load("../desktop/lib/chat/role-tools.cjs");
const { instructions } = load("../desktop/lib/chat/bot-context.cjs");
const { expertSources } = load("../desktop/lib/plugins.cjs");
const topicId = "top_resident";
const plugin = "plugin:probe";
const manifest = {
  schemaVersion: 1, id: "probe", version: "1.0.0", entry: "./entry.mjs", workspaceDir: "assets",
  displayName: "测试台", standaloneName: "Probe", uiIcon: "x", description: "模拟专业工具",
  layer1: { title: "测试台", coverage: "测试", assetLocation: "assets/",
    bootstrapTool: 'probe_get_guidance(category="bootstrap")', tools: ["probe_get_guidance"] },
  expert: { name: "测试专家", description: "核查材料", instructions: "probe.md" },
};
let dir: string, root: string, pluginDir: string, host: any, homeId: string, sources: any[];
const call = (op: string, data: object = {}) => host.call(op, { topicId, ...data }, root);
// 旧版本已落盘的会话。新宿主不再暴露创建这一身份的入口。
async function legacyExpert() {
  const prior = (await host.call("listBotSessions", topicId, root)).sessions.find((s: any) => s.residentPage === plugin);
  if (prior) return prior;
  const session = host.j.session(await call("createSession", { roleId: "probe", title: "测试专家" }));
  session.residentPage = plugin;
  host.j.update(session);
  return host.j.public(session);
}
const start = async (sessionId: string) => {
  await call("sendMessage", { sessionId, text: "核对这份报告", clientOperationId: randomUUID() });
  return host.live.get(sessionId).connection;
};
const model = vi.fn(() => ({
  async send() { await new Promise<void>(() => {}); },
  async close() {},
}));
async function boot() {
  host = new Host(join(dir, "ui"), () => {}, model);
  await host.syncRoles({ sources, revision: 1 });
  homeId = (await host.call("listBotSessions", topicId, root)).bot.homeChatId;
}
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "dashbear-resident-"));
  root = join(dir, "project");
  pluginDir = join(dir, "probe");
  await mkdir(root);
  await mkdir(pluginDir);
  await writeFile(join(pluginDir, "dashbear-plugin.json"), JSON.stringify(manifest));
  await writeFile(join(pluginDir, "probe.md"), "本域专用正文");
  await writeFile(join(pluginDir, "entry.mjs"), [
    'export function createDashBearPlugin(){ return { manifest: ' + JSON.stringify(manifest) + ',',
    'registerMcpTools(){}, async getExpertGuidanceSnapshot(){ return { entries: [] }; },',
    'registerExpertTools(server){ server.registerTool("probe_get_guidance",{description:"测试入口"},',
    'async () => ({content:[{type:"text",text:"ok"}]})); } }; }',
  ].join("\n"));
  vi.stubEnv("DASHBEAR_KERNEL_CONFIG", join(dir, "kernel.json"));
  await writeFile(join(dir, "kernel.json"), JSON.stringify({ plugins: { paths: [pluginDir] } }));
  sources = await expertSources(undefined, { pluginPaths: [pluginDir] });
  model.mockClear();
  await boot();
});
afterEach(async () => {
  await host?.close();
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

it("旧专家入口只恢复历史，不会因浏览创建会话或启动模型", async () => {
  const page = await legacyExpert();
  const child = await call("createSession", { roleId: "probe" });
  expect(child.residentPage).toBeUndefined();
  expect([page, child].filter(globalSession)).toEqual([page, child]);
  expect(filterSubchats([page, child], "", new Set())).toEqual([page, child]);
  expect(filterSubchats([page], "测试专家", new Set())).toEqual([page]);
  expect(host.j.bot(topicId).selectedSessionId).toBe(homeId);
  await expect(call("createSession", { residentPage: plugin, roleId: "probe" })).rejects.toThrow();
  await call("selectSession", { sessionId: page.sessionId });
  await host.close();
  await boot();
  expect(host.j.bot(topicId)).toMatchObject({ homeChatId: homeId, selectedSessionId: page.sessionId });
  expect((await legacyExpert()).sessionId).toBe(page.sessionId);
  expect(model).not.toHaveBeenCalled();
});

it("多段副对话共享课题身份，草稿、历史和模型独立，重启后保留主聊与选中对话", async () => {
  const opts = { roleId: "core", parallel: true };
  const req = { ...opts, requestId: randomUUID(), title: "第一章", model: "first" };
  const [a, replay, b] = await Promise.all([
    call("createSession", req), call("createSession", req), call("createSession", { ...opts, title: "第二章", model: "second" }),
  ]);
  expect(a).toMatchObject({ role: "parallel", roleId: "core", model: "first" });
  expect(a.sessionId).toBe(replay.sessionId);
  expect(new Set([homeId, a.sessionId, b.sessionId]).size).toBe(3);
  await expect(call("createSession", { roleId: "core" })).rejects.toThrow();
  await expect(call("createSession", { ...opts, parentSessionId: homeId, assignment: "派工" })).rejects.toThrow();
  await expect(call("createSession", { roleId: "general", parallel: true })).rejects.toThrow();
  await call("selectSession", { sessionId: b.sessionId });
  await call("saveDraft", { sessionId: a.sessionId, text: "草稿甲", attachmentIds: [], clientOperationId: randomUUID() });
  host.j.message(host.j.session(a), { type: "notice", text: "第一章记录" });
  await host.close();
  await boot();
  const restored = await host.call("listBotSessions", topicId, root);
  expect(restored.bot).toMatchObject({ homeChatId: homeId, selectedSessionId: b.sessionId });
  expect(restored.bot.model).toBeUndefined();
  expect(await call("getSnapshot", a)).toMatchObject({ draft: { text: "草稿甲" }, session: { model: "first" } });
  expect(await call("getSnapshot", b)).toMatchObject({ draft: { text: "" }, session: { model: "second" } });
  expect(JSON.stringify(await call("getSnapshot", b))).not.toContain("第一章记录");
  expect(JSON.stringify(await call("getSnapshot", { sessionId: homeId }))).not.toContain("第一章记录");
  expect(model).not.toHaveBeenCalled();
  const preview = await call("previewRole", { sessionId: a.sessionId, roleId: "core", provider: "codex" });
  const conn = await start(a.sessionId);
  expect(conn.cwd).toBe(root);
  expect(instructions(conn)).toBe(preview);
  expect(conn.onProposeExpert).toBeTypeOf("function");
  expect(conn.guidance.experts.map((r: any) => r.id)).toEqual(["general", "probe"]);
  conn.onProposeExpert({ roleId: "probe", task: "核对" });
  const card = (await call("getSnapshot", a)).messages.find((m: any) => m.expertProposal);
  const data = { roleId: "probe", requestId: card.id, assignment: "核对", reportToParent: true };
  await expect(call("createSession", { ...data, parentSessionId: b.sessionId })).rejects.toThrow();
  expect((await call("createSession", { ...data, parentSessionId: a.sessionId })).parentSessionId).toBe(a.sessionId);
});

it("主聊天直接创建执行会话不唤醒常驻身份，页面助手可以并列派工，不能冒充来源或再次转派", async () => {
  const page = await legacyExpert();
  const main = await start(homeId);
  expect(instructions(main)).not.toContain("本域专用正文");
  main.onProposeExpert({ roleId: "probe", task: "核对" });
  const card = async (sessionId: string) =>
    (await call("getSnapshot", { sessionId })).messages.find((m: any) => m.expertProposal);
  const data = { parentSessionId: homeId, requestId: (await card(homeId)).id, assignment: "核对", roleId: "probe" };
  const child = await call("createSession", data);
  expect(child.sessionId).not.toBe(page.sessionId);
  expect(child.residentPage).toBeUndefined();
  expect(host.live.has(page.sessionId)).toBe(false);
  const worker = await start(child.sessionId);
  expect(worker.onProposeExpert).toBeUndefined();
  expect(worker.onPageCollaboration).toBeUndefined();
  expect(() => main.onProposeExpert({ roleId: "core", task: "转交" })).toThrow();
  await expect(call("createSession", { ...data, parentSessionId: page.sessionId })).rejects.toThrow();
  await expect(call("createSession", { ...data, requestId: randomUUID(), parentSessionId: child.sessionId })).rejects.toThrow();

  const preview = await call("previewRole", { sessionId: page.sessionId, roleId: "probe", provider: "codex" });
  const receiver = await start(page.sessionId);
  expect(preview).toBe(instructions(receiver));
  expect(preview).toContain("无需预读主干");
  expect(preview).toContain("probe_get_guidance");
  expect(preview).toContain("dashbear_propose_expert");
  expect(receiver.cwd).not.toBe(worker.cwd);
  expect(receiver.guidance.residentRoot).toBe(worker.guidance.residentRoot);
  receiver.onProposeExpert({ roleId: "probe", task: "制作候选" });
  const dispatch = { ...data, parentSessionId: page.sessionId, requestId: (await card(page.sessionId)).id };
  await expect(call("createSession", { ...dispatch, parentSessionId: homeId })).rejects.toThrow();
  await expect(call("createSession", { ...dispatch, requestId: randomUUID() })).rejects.toThrow();
  const results = await Promise.all([call("createSession", dispatch), call("createSession", dispatch)]);
  expect(results[0].sessionId).toBe(results[1].sessionId);
  expect(results[0].residentPage).toBeUndefined();
  expect(results[0].parentSessionId).toBe(page.sessionId);
  expect((await call("getSnapshot", results[0])).draft.text).toBe("核对");
});

it("插件停用保留讨论，旧连接失效，重启用后接待身份不变，主聊天刷新执行者目录", async () => {
  const page = await legacyExpert();
  const active = await start(page.sessionId);
  const main = await start(homeId);
  expect(main.guidance.experts.map((r: any) => r.id)).toEqual(["general", "probe"]);
  await host.syncRoles({ sources: [], revision: 2 });
  expect((await legacyExpert()).sessionId).toBe(page.sessionId);
  await expect(start(page.sessionId)).rejects.toThrow(/停用/);
  expect(() => main.onProposeExpert({ roleId: "probe", task: "核验" })).toThrow();
  await host.live.get(homeId).close();
  const fresh = await start(homeId);
  expect(fresh.guidance.experts.map((r: any) => r.id)).toEqual(["general"]);
  fresh.onProposeExpert({ roleId: "general", task: "核对文件" });
  await host.syncRoles({ sources, revision: 3 });
  expect((await legacyExpert()).sessionId).toBe(page.sessionId);
  const resumed = await start(page.sessionId);
  expect(resumed.cwd).toBe(active.cwd);
  await expect(active.onPageCollaboration({ action: "lookup" })).rejects.toThrow();
  expect(() => active.onProposeExpert({ roleId: "probe", task: "核对" })).toThrow();
});

it("真实 MCP 只有接待者可以咨询、邀请和建议派工，咨询轮不再转派", async () => {
  const kernel = await startTestKernel();
  const close: (() => Promise<void>)[] = [];
  async function connect(sessionId: string) {
    const conn = await start(sessionId);
    const tools = await roleTools(conn);
    const client = new Client({ name: "resident-test", version: "1" });
    close.push(async () => { await client.close(); tools.close(); });
    await client.connect(new StdioClientTransport(tools.servers.dashbear_role));
    const names = (await client.listTools()).tools.map(t => t.name);
    const call = (name: string, args: object) =>
      client.callTool({ name, arguments: { ...args } }).catch(() => ({ isError: true }));
    return { names, call };
  }
  try {
    await writeFile(join(dir, "kernel.json"), JSON.stringify({
      callers: [{ token: TOKEN_A, kind: "external-agent" }],
      port: kernel.running.port, plugins: { paths: [pluginDir] },
    }));
    const record = vi.fn(async (_s: any, _request: any) => ({ status: "proposed" }));
    host.pageCollaboration = record;
    const helper = "dashbear_collaborate", propose = "dashbear_propose_expert";
    const assignment = { roleId: "general", task: "核实引用" };
    const page = await legacyExpert();
    const client = await connect(page.sessionId);
    expect(client.names).toEqual(expect.arrayContaining([helper, propose, "probe_get_guidance", "research_get_guidance"]));
    expect((await client.call(propose, assignment)).isError).not.toBe(true);
    for (const args of [{ action: "invite" }, { action: "lookup", targetId: "other" },
      { action: "consult", targetId: "other", topicId }, { action: "send", targetId: "other" }]) {
      expect((await client.call(helper, args)).isError).toBe(true);
    }
    expect(record).not.toHaveBeenCalled();
    const child = await call("createSession", { roleId: "probe" });
    for (const args of [{ action: "lookup" }, { action: "invite", targetId: child.sessionId },
      { action: "consult", targetId: child.sessionId, question: "依据？" }]) {
      expect((await client.call(helper, args)).isError).not.toBe(true);
      expect(record).toHaveBeenLastCalledWith(host.j.session(page), expect.objectContaining(args));
    }
    host.isConsultation = () => true;
    expect((await client.call(propose, assignment)).isError).toBe(true);
    expect((await client.call(helper, { action: "lookup" })).isError).toBe(true);
    host.isConsultation = () => false;
    const worker = await connect(child.sessionId);
    for (const tool of [helper, propose]) {
      expect(worker.names).not.toContain(tool);
      expect((await worker.call(tool, tool === helper ? { action: "lookup" } : assignment)).isError).toBe(true);
    }
    expect(record).toHaveBeenCalledTimes(3);
  } finally {
    await Promise.all(close.map(fn => fn()));
    await kernel.close();
  }
}, 30000);

it("Codex 文件登记只接收本轮完成回执，区分课题与私有 cwd，不从 diff、子线程或重放推测", async () => {
  const record = vi.fn();
  host.pages.recordOutputs = record;
  async function adapter(sessionId: string) {
    const conn = await start(sessionId);
    const live = host.live.get(sessionId);
    const rpc = new RpcAdapter(conn, dir, (e: object) => live.event(e), vi.fn());
    Object.assign(rpc, { id: sessionId, active: {}, turn: "turn" });
    return (changes: object[], item = {}, params = {}, method = "item/completed") => rpc.frame({
      method, params: { threadId: sessionId, turnId: "turn", ...params,
        item: { type: "fileChange", id: randomUUID(), status: "completed", changes, ...item } },
    });
  }
  const page = await legacyExpert();
  const change = await adapter(page.sessionId);
  const addition = { path: join(root, "docs", "fig.svg"), kind: { type: "add" }, diff: "+line" };
  const absolute = [addition];
  change(absolute, {}, {}, "item/started");
  change(absolute, { status: "failed" });
  change(absolute, { status: undefined });
  change(absolute, {}, { threadId: "child" });
  change(absolute, {}, { turnId: "stale" });
  change(absolute, {}, { _meta: { isReplay: true } });
  change([{ path: "private.txt", kind: "add" }, { path: join(dir, "other.txt"), kind: "delete" },
    { ...addition, kind: { type: "update", move_path: "moved" } }, { path: addition.path, diff: "add x" }]);
  await Promise.resolve();
  expect(record).not.toHaveBeenCalled();
  change(absolute, { id: "edit" });
  change(absolute, { id: "edit" });
  await Promise.resolve();
  expect(record).toHaveBeenCalledTimes(1);
  expect(record).toHaveBeenCalledWith(host.j.session(page), [{ path: "docs/fig.svg", kind: "add" }]);
  const visible = JSON.stringify((await call("getSnapshot", page)).messages);
  expect(visible).not.toContain("other.txt");
  expect(visible).not.toContain("private.txt");
  expect(visible).not.toContain("outputs");
  const main = await adapter(homeId);
  main([{ path: "a/b", kind: { type: "update" } }, { path: "old.txt", kind: "delete" },
    { path: "../escape", kind: "add" }]);
  await Promise.resolve();
  expect(record).toHaveBeenLastCalledWith(host.j.session({ topicId, sessionId: homeId }),
    [{ path: "a/b", kind: "update" }, { path: "old.txt", kind: "delete" }]);
});

it.each(["页面先确认", "主聊天先建草稿", "用户另写草稿", "主聊天已发送"])("同一张委派卡只创建一位执行者，%s", async order => {
  const page = (action: string, data: object = {}) => call("pageChat", {
    action, pageId: plugin, context: { key: "item_1", title: "核实样本" },
    originSessionId: homeId, clientOperationId: randomUUID(), ...data,
  });
  const first = await page("send", { text: "核对记录" });
  const assignment = "比对两个样本";
  host.live.get(homeId).connection.onProposeExpert({ roleId: "general", task: assignment });
  const read = await page("read", { discussionId: first.discussionId });
  const messageId = read.messages.find((m: any) => m.expertProposal).id;
  const dispatch = { discussionId: read.discussionId, version: read.version, messageId, clientOperationId: randomUUID() };
  const manual = () => call("createSession", {
    roleId: "general", assignment, parentSessionId: homeId, requestId: messageId,
  });
  if (order !== "页面先确认") {
    const { sessionId } = await manual();
    expect((await call("getSnapshot", { sessionId })).draft.text).toBe(assignment);
    if (order === "用户另写草稿")
      await call("saveDraft", { sessionId, text: "不要清除我的草稿", attachmentIds: [] });
    if (order === "主聊天已发送")
      await call("sendMessage", { sessionId, text: assignment, clientOperationId: randomUUID() });
  }
  if (order === "主聊天已发送") {
    await expect(page("dispatch", dispatch)).rejects.toThrow();
  } else {
    const [work] = await Promise.all([page("dispatch", dispatch), page("dispatch", dispatch)]);
    await page("dispatch", { discussionId: work.discussionId, version: work.version, messageId });
  }
  const child = await manual();
  const snap = await call("getSnapshot", child);
  expect(snap.messages.filter((m: any) => m.type === "user")).toHaveLength(1);
  expect(snap.draft.text).toBe(order === "用户另写草稿" ? "不要清除我的草稿" : "");
  expect((await host.call("listBotSessions", topicId, root)).sessions).toHaveLength(2);
});
