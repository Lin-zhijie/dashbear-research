import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const load = createRequire(import.meta.url);
const { Host } = load("../desktop/lib/chat/host.cjs");
const { RpcAdapter } = load("../desktop/lib/chat/rpc-adapter.cjs");
const { registerChat } = load("../desktop/lib/chat/ipc.cjs");
const { instructions, claudeOptions, contextBlocks } = load("../desktop/lib/chat/bot-context.cjs");
const topicId = "top_soul", core = { roleId: "core", topicId };
const connections: any[] = [];
const sentTurns: { text: string; blocks: string[] }[] = [];
let dir: string, root: string, host: any, release: () => void;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "dashbear-soul-"));
  root = join(dir, "topic");
  await mkdir(root);
  connections.length = 0;
  sentTurns.length = 0;
  host = new Host(join(dir, "workbench"), undefined, (s: any, _: string, emit: Function) => {
    connections.push(s);
    const adapter: any = { session: s, codex: true };
    adapter.send = async (text: string) => {
      const blocks = contextBlocks(adapter, text).map((b: any) => b.text);
      sentTurns.push({ text, blocks });
      if (text === "等待") await new Promise<void>((resolve) => { release = resolve; });
      emit({ type: "text", delta: "答复" });
    };
    adapter.close = async () => {};
    return adapter;
  });
});

afterEach(async () => {
  if (!host.closed) await host.close();
  await rm(dir, { recursive: true, force: true });
});

async function save(roleId: string, scope: "shared" | "global" | "topic", text: string) {
  const request = scope === "shared" ? { roleId } : { roleId, topicId };
  const { version } = (await host.call("readSouls", request, root))[scope];
  return host.call("saveSoul", { ...request, scope, text, expectedVersion: version }, root);
}
const home = async (id = topicId, cwd = root) => (await host.call("listBotSessions", id, cwd)).sessions[0];
const send = (s: any, text = "继续") =>
  host.call("sendMessage", { topicId: s.topicId, sessionId: s.sessionId, clientOperationId: randomUUID(), text });
const preview = (roleId: string, provider = "codex") =>
  host.call("previewRole", { roleId, topicId, provider }, root);
const details = (roleId: string, sessionId?: string) =>
  host.call("previewRole", { roleId, topicId, sessionId, provider: "codex", detailed: true }, root);
function checkSections(result: { text: string, sections: { id: string, title: string, text: string }[] }, ids: string[]) {
  expect(result.sections.map((s) => s.id)).toEqual(ids);
  expect(result.sections.every((s) => s.title && s.text)).toBe(true);
  expect(result.sections.map((s) => s.text).join("\n\n")).toBe(result.text);
}

it("主聊和两位副 Bot 复用同一套偏好，增量投递记录按会话隔离", async () => {
  const main = await home();
  const create = () => host.call("createSession", { topicId, parallel: true, roleId: "core" }, root);
  const [one, two] = await Promise.all([create(), create()]);
  await save("core", "topic", "保留行号");
  for (const s of [main, one, two]) {
    await send(s);
    expect(sentTurns.at(-1)?.blocks.join(" ")).toContain("保留行号");
    expect((await details("core", s.sessionId)).text).toBe((await preview("core")));
  }
  await send(one);
  expect(sentTurns.at(-1)?.blocks.join(" ")).not.toContain("保留行号");
  await save("core", "topic", "保留行号与标题");
  for (const s of [one, main, two]) {
    await send(s);
    expect(sentTurns.at(-1)?.blocks.join(" ")).toContain("保留行号与标题");
  }
});

it("系统前缀不含 SOUL.md，SOUL.md 一律走会话增量注入，普通消息与会话库不保存偏好副本", async () => {
  const role = (await host.call("listRoles")).find((r: any) => r.id === "core");
  await save("core", "global", "全局密文甲");
  const layers = await save("core", "topic", "课题密文乙");
  const config = await preview("core");
  const result = await details("core");
  checkSections(result, ["common", "delegation", "manual"]);
  expect(result.text).toBe(config);
  expect(result.text).toContain("接受宿主增量更新");
  expect(result.text).not.toMatch(/全局密文甲|课题密文乙/);
  const soulAddition = result.additions.find((a: any) => a.id === "soul");
  expect(soulAddition.text).toMatch(/冲突时以课题 SOUL\.md 为准[\s\S]*全局密文甲[\s\S]*课题密文乙/);
  expect(result.additions.find((a: any) => a.id === "systemRulesUpdate").text).toContain("【DashBear 系统规则更新】");
  const system = await host.call("previewRole", { roleId: "core", topicId, provider: "codex", detailed: true, systemOnly: true }, root);
  checkSections(system, ["common", "delegation", "manual"]);
  expect(system.sections).toEqual(result.sections);
  expect(JSON.stringify(system)).not.toMatch(/全局密文甲|课题密文乙|globalSoul|topicSoul/);
  expect(result.sections[1].text).toContain("原生子 Agent");
  expect(config).toContain(role.instructions);
  expect(connections).toHaveLength(0);
  expect(host.j.db.prepare("SELECT COUNT(*) AS n FROM sessions").get().n).toBe(0);
  const s = await home();
  expect(await details("core", s.sessionId)).toEqual(result);
  await send(s);
  const conn = connections[0];
  expect(instructions(conn)).toBe(config);
  expect(sentTurns[0].blocks.join("\n")).toMatch(/【个人偏好 · SOUL\.md[\s\S]*全局密文甲[\s\S]*课题密文乙/);
  const claude = { ...conn, role: s.role, topicId, provider: "claude" };
  expect(claudeOptions(claude).systemPrompt.append).toBe(await preview("core", "claude"));
  const acp = { session: { ...claude, provider: "dsh" } };
  const acpFirst = contextBlocks(acp, "正文");
  expect(acpFirst[0].text).toContain(await preview("core", "other"));
  expect(acpFirst[1].text).toContain("全局密文甲");
  expect(acpFirst[2].text).toContain("可委派角色目录");
  expect(contextBlocks(acp, "继续")).toEqual([]);
  await send(s);
  expect(connections).toHaveLength(1);
  // 无变化时第二轮不再重复发送 SOUL.md
  expect(sentTurns[1].blocks).toEqual([]);
  expect(conn.guidance.souls.global.version).toBe(layers.global.version);
  expect(conn.guidance.souls.topic.version).toBe(layers.topic.version);
  for (const table of ["messages", "sessions"]) {
    const rows = JSON.stringify(host.j.db.prepare("SELECT data FROM " + table).all());
    expect(rows).not.toContain("密文");
    expect(rows).not.toContain(JSON.stringify(layers.global.path));
    expect(rows).not.toContain(JSON.stringify(layers.topic.path));
  }
});

it("按来源保留完整原文，系统注入只读禁止用户修改，SOUL.md 独立归入会话增量示例", async () => {
  const role = (await host.call("listRoles")).find((r: any) => r.id === "general");
  await expect(
    host.call("saveRole", { roleId: role.id, instructions: "尝试篡改", expectedVersion: role.version }),
  ).rejects.toThrow("不支持用户修改");
  await save(role.id, "global", "  ");
  await save(role.id, "topic", "## 共同指导\r\n只属于课题\r\n");
  await writeFile(join(root, "AGENTS.md"),
    "<!-- DASHBEAR:AGENTS:BEGIN version=1 -->\n受管段\n<!-- DASHBEAR:AGENTS:END -->\n用户部分");
  const result = await details(role.id);
  checkSections(result, ["common", "delegation", "manual", "userRules"]);
  expect(result.sections[2].text).toBe(role.instructions);
  expect(result.sections[3].text).toBe("## 工作区用户约定\n用户部分");
  expect(result.additions.find((a: any) => a.id === "soul").text).toContain("【课题 SOUL.md】\n## 共同指导\r\n只属于课题");
  expect(result.text).toBe(await preview(role.id));
  expect(connections).toHaveLength(0);
  expect(host.j.db.prepare("SELECT COUNT(*) AS n FROM sessions").get().n).toBe(0);
});

it("会话预览核对归属，只读解析工作区和材料，首次投递与预览逐字一致", async () => {
  const directoryPath = join(root, "runs", "explore", "preview");
  const run = { id: "run_preview", topicId, status: "active", directoryPath };
  await mkdir(directoryPath, { recursive: true });
  await writeFile(join(directoryPath, "run.json"), JSON.stringify(run));
  await writeFile(join(root, "AGENTS.md"), "本地约定");
  host.lookupRun = vi.fn(async () => run);
  const s = await host.call("createSession", { topicId, runId: run.id, inputs: ["资料/表.csv"] }, root);
  host.lookupRun.mockClear();
  const request = { topicId, sessionId: s.sessionId, roleId: "general", provider: "codex", detailed: true };
  const changes = () => host.j.db.prepare("SELECT total_changes() AS n").get().n;
  const before = changes();
  const files = () => readdir(dir, { recursive: true }).then((items) => items.sort());
  const beforeFiles = await files();
  await expect(details("core", s.sessionId)).rejects.toThrow(/不匹配/);
  await expect(host.call("previewRole", request, dir)).rejects.toThrow(/不匹配/);
  await expect(host.call("previewRole", { ...request, topicId: "other" }, root)).rejects.toThrow(/课题/);
  await expect(host.call("previewRole", { ...request, topicId: undefined })).rejects.toThrow(/课题/);
  const result = await host.call("previewRole", { ...request, cwd: dir, apiKey: "伪造密钥", inputs: ["伪造材料"] }, root);
  checkSections(result, ["common", "delegation", "manual", "userRules"]);
  expect(JSON.stringify(result)).not.toContain("伪造");
  const manifestAddition = result.additions.find((a: any) => a.id === "manifest");
  const manifest = JSON.parse(manifestAddition.text.split("\n")[1]);
  expect(manifest).toMatchObject({
    topicRoot: root, sessionRoot: join(host.dir, "assignments", s.sessionId),
    currentRunId: run.id, materials: [join(directoryPath, "artifacts", "资料", "表.csv")],
  });
  expect(changes()).toBe(before);
  expect(await files()).toEqual(beforeFiles);
  expect(host.lookupRun).not.toHaveBeenCalled();
  expect(connections).toHaveLength(0);
  await send(s);
  expect(instructions(connections[0])).toBe(result.text);
  expect(host.lookupRun).toHaveBeenCalledTimes(1);
  host.lookupRun.mockClear();
  await writeFile(join(directoryPath, "run.json"), JSON.stringify({ ...run, status: "archived" }));
  const next = await details(request.roleId, s.sessionId);
  expect(next.additions.find((a: any) => a.id === "manifest").text).toContain("run_preview");
  expect(next.text).toBe(result.text);
  expect(next.warning).toBeUndefined();
  await writeFile(join(directoryPath, "run.json"), "{}");
  const unavailable = await details(request.roleId, s.sessionId);
  expect(unavailable.warning).toContain("未能在本机核实");
  expect(unavailable.text).toBe(next.text);
  expect(host.lookupRun).not.toHaveBeenCalled();
  expect(host.live.get(s.sessionId).reconnect).toBeFalsy();
  expect(instructions(connections[0])).toBe(result.text);
});

it("不支持恢复的 ACP 会话等到普通消息再补发新偏好，无变化时复用", async () => {
  const prompts: any[] = [];
  host.factory = (s: any, dir: string, emit: Function, ask: Function) => {
    connections.push(s);
    return new RpcAdapter(s, dir, emit, ask, () => ({
      async call(method: string, params: any) {
        if (method === "initialize") return { agentCapabilities: {} };
        if (method === "session/new") return { sessionId: "original" };
        if (method !== "session/prompt") throw Error("不支持恢复");
        prompts.push(params.prompt);
        return { stopReason: "end_turn" };
      },
      async close() {},
    }), async () => ({ args: [], env: {} }));
  };
  const s = await home();
  await host.call("setOption", { ...s, provider: "dsh" }, root);
  await send(s);
  await save("core", "global", "新的全局偏好");
  await send(s, "/status");
  expect(prompts[1]).toEqual([{ type: "text", text: "/status" }]);
  await send(s);
  expect(prompts[2][0].text).toContain("新的全局偏好");
  await send(s);
  expect(prompts[3]).toEqual([{ type: "text", text: "继续" }]);
  expect(connections).toHaveLength(1);
});

it("进行中的会话使用原快照，SOUL.md 修改、外部编辑和清空均不断线热注入，不破坏前缀", async () => {
  const s = await home();
  const first = await send(s, "等待");
  const active = host.live.get(s.sessionId);
  await host.call("queueMessage", {
    ...s, action: "add", turnId: first.turnId, version: 0, text: "下一条", clientOperationId: randomUUID(),
  });
  const { topic } = await save("core", "topic", "偏好一");
  expect(active.active()).toBe(true);
  expect(sentTurns[0].blocks.join("\n")).not.toContain("偏好一");
  release();
  await vi.waitFor(() => expect(sentTurns).toHaveLength(2));
  // 全程复用同一条活连接，不断线、不重连
  expect(connections).toHaveLength(1);
  expect(sentTurns[1].blocks.join("\n")).toContain("偏好一");
  await writeFile(topic.path, "偏好二");
  await send(s);
  expect(connections).toHaveLength(1);
  expect(sentTurns[2].blocks.join("\n")).toMatch(/SOUL\.md 已更新[\s\S]*偏好二/);
  await writeFile(topic.path, "偏好二");
  await send(s);
  expect(connections).toHaveLength(1);
  expect(sentTurns[3].blocks).toEqual([]);
  await save("core", "topic", "");
  await send(s);
  expect(connections).toHaveLength(1);
  expect(sentTurns[4].blocks.join("\n")).toContain("SOUL.md 已清空");
});

it("Codex 会话：SOUL.md 修改热注入且压缩后自动重注入；系统注入升级先做单轮热注入并在下次压缩后替换底层前缀", async () => {
  const rpcCalls: { method: string; params: any }[] = [];
  let notifyFn: ((method: string, params: any) => void) | undefined;
  let threadCounter = 0;

  const makeRpcFactory = () => (s: any, d: string, emit: Function, ask: Function) => {
    connections.push(s);
    let adapter!: any;
    adapter = new RpcAdapter(
      s,
      d,
      emit,
      ask,
      () => ({
        async call(method: string, params: any) {
          rpcCalls.push({ method, params });
          if (method === "initialize") return { agentCapabilities: {} };
          if (method === "config/read") return { config: { mcp_servers: {} } };
          if (method === "mcpServerStatus/list") {
            return { data: [{ name: "dashbear_role", tools: { research_get_guidance: {} } }] };
          }
          if (method === "thread/start") {
            threadCounter += 1;
            return {
              thread: { id: "thr_" + threadCounter, cwd: params.cwd },
              runtimeWorkspaceRoots: params.runtimeWorkspaceRoots,
              sandbox: { type: params.sandbox === "danger-full-access" ? "dangerFullAccess" : "readOnly" },
              approvalPolicy: params.approvalPolicy,
              model: "gpt-test",
            };
          }
          if (method === "thread/resume") {
            return {
              thread: { id: params.threadId, cwd: params.cwd },
              runtimeWorkspaceRoots: params.runtimeWorkspaceRoots,
              sandbox: { type: params.sandbox === "danger-full-access" ? "dangerFullAccess" : "readOnly" },
              approvalPolicy: params.approvalPolicy,
              model: "gpt-test",
            };
          }
          if (method === "turn/start") {
            const turnId = "turn_" + rpcCalls.length;
            notifyFn = (m: string, p: any) => adapter.frame({ method: m, params: p });
            queueMicrotask(() => {
              adapter.frame({ method: "turn/started", params: { threadId: params.threadId, turn: { id: turnId } } });
              if (params.input.some((b: any) => b.text === "触发自动压缩")) {
                adapter.frame({
                  method: "item/completed",
                  params: { threadId: params.threadId, turnId, item: { id: "cmp_1", type: "contextCompaction" } },
                });
              }
              adapter.frame({
                method: "item/agentMessage/delta",
                params: { threadId: params.threadId, turnId, itemId: "m1", delta: "收到" },
              });
              adapter.frame({
                method: "turn/completed",
                params: { threadId: params.threadId, turn: { id: turnId, status: "completed" } },
              });
            });
            return { turn: { id: turnId } };
          }
          return {};
        },
        notify() {},
        async close() {},
      }),
      async () => ({ args: [], env: {} }),
    );
    return adapter;
  };

  await writeFile(join(root, "AGENTS.md"), "旧版系统规则条款");

  host.factory = makeRpcFactory();
  await save("general", "topic", "初始课题风格");
  const s = await host.call("createSession", { topicId, roleId: "general" }, root);
  const waitIdle = async (h = host) =>
    vi.waitFor(() => expect(h.j.session({ topicId, sessionId: s.sessionId }).status).toBe("idle"));

  // 第 1 轮：新建线程，developerInstructions 含旧版系统规则且不含 SOUL.md；turn/start 附带 SOUL.md
  await host.call("sendMessage", { topicId, sessionId: s.sessionId, clientOperationId: randomUUID(), text: "第一轮" }, root);
  await waitIdle();
  const startCall = rpcCalls.find((c) => c.method === "thread/start")!;
  expect(startCall.params.developerInstructions).toContain("旧版系统规则条款");
  expect(startCall.params.developerInstructions).not.toContain("初始课题风格");
  const turn1 = rpcCalls.filter((c) => c.method === "turn/start")[0]!;
  const turn1Text = turn1.params.input.map((x: any) => x.text).join("\n");
  expect(turn1Text).toContain("初始课题风格");
  expect(turn1Text).not.toContain("【DashBear 系统规则更新】");

  // 模拟开发/升级修改系统注入内容 + 桌面端重启后继续该老会话
  await writeFile(join(root, "AGENTS.md"), "新版系统规则条款");
  await host.close();

  const host2 = new Host(join(dir, "workbench"), undefined, makeRpcFactory());
  try {
    // 第 2 轮：重启恢复老线程，thread/resume 故意不传 developerInstructions 以保住 KV 缓存，改为单轮热注入
    await host2.call("sendMessage", { topicId, sessionId: s.sessionId, clientOperationId: randomUUID(), text: "升级后首轮" }, root);
    await waitIdle(host2);
    const resume1 = rpcCalls.filter((c) => c.method === "thread/resume")[0]!;
    expect(resume1.params.developerInstructions).toBeUndefined();
    const turn2 = rpcCalls.filter((c) => c.method === "turn/start")[1]!;
    const turn2Text = turn2.params.input.map((x: any) => x.text).join("\n");
    expect(turn2Text).toContain("【DashBear 系统规则更新】");
    expect(turn2Text).toContain("新版系统规则条款");
    expect(turn2Text).not.toContain("初始课题风格");

    // 第 3 轮：不再重复热注入系统规则；但本轮触发上下文压缩
    await host2.call("sendMessage", { topicId, sessionId: s.sessionId, clientOperationId: randomUUID(), text: "触发自动压缩" }, root);
    await waitIdle(host2);
    const turn3 = rpcCalls.filter((c) => c.method === "turn/start")[2]!;
    const turn3Text = turn3.params.input.map((x: any) => x.text).join("\n");
    expect(turn3Text).not.toContain("【DashBear 系统规则更新】");
    expect(host2.j.session({ topicId, sessionId: s.sessionId }).pendingPrefixRefresh).toBe(true);

    // 第 4 轮（压缩后的第一轮）：趁压缩窗口重连并用新版 developerInstructions 替换底层前缀，同时重新注入最新 SOUL.md
    await host2.call("sendMessage", { topicId, sessionId: s.sessionId, clientOperationId: randomUUID(), text: "压缩后首轮" }, root);
    await waitIdle(host2);
    const resume2 = rpcCalls.filter((c) => c.method === "thread/resume")[1]!;
    expect(resume2.params.developerInstructions).toContain("新版系统规则条款");
    expect(resume2.params.developerInstructions).not.toContain("初始课题风格");
    expect(host2.j.session({ topicId, sessionId: s.sessionId }).pendingPrefixRefresh).toBeUndefined();
    const turn4 = rpcCalls.filter((c) => c.method === "turn/start")[3]!;
    const turn4Text = turn4.params.input.map((x: any) => x.text).join("\n");
    expect(turn4Text).not.toContain("【DashBear 系统规则更新】");
    expect(turn4Text).toContain("初始课题风格");
    expect(notifyFn).toBeDefined();
  } finally {
    await host2.close();
  }
});

it("插件专家和分支从课题根取偏好，主聊天、通用助手及其他课题分别隔离", async () => {
  await writeFile(join(dir, "role.md"), "专家手册");
  await host.syncRoles({ revision: 1, sources: [{
    pluginDir: dir, ready: true,
    manifest: {
      id: "probe", displayName: "核验台", workspaceDir: "library", version: "1",
      layer1: { bootstrapTool: "probe_get_guidance" },
      expert: { name: "第四专家", description: "查证资料", instructions: "role.md", icon: "missing.png" },
    },
  }] });
  await save("core", "shared", "所有角色共用");
  await save("core", "global", "主聊专用");
  await save("probe", "global", "专家通用");
  await save("probe", "topic", "甲课题专用");
  await mkdir(join(root, "AGENTS.md"));
  expect((await details("core")).additions.find((a: any) => a.id === "experts")?.text).toContain("第四专家");
  const partial = await details("probe");
  expect(partial.warning).toContain("AGENTS.md");
  checkSections(partial, ["common", "delegation", "manual"]);
  expect(await preview("probe")).toMatch(/probe_get_guidance[\s\S]*专家手册/);
  expect(partial.additions.find((a: any) => a.id === "soul").text).toContain("甲课题专用");
  expect((await details("general")).additions.find((a: any) => a.id === "soul").text).not.toMatch(/专家通用|甲课题专用|主聊专用/);
  await rm(join(root, "AGENTS.md"), { recursive: true });
  await writeFile(join(root, "AGENTS.md"), "工作区约定");
  const s = await host.call("createSession", { topicId, roleId: "probe" }, root);
  const result = await details("probe", s.sessionId);
  checkSections(result, ["common", "delegation", "manual", "userRules"]);
  expect(await readdir(root)).not.toContain("library");
  await send(s);
  const guide = instructions(connections[0]);
  expect(guide).toBe(result.text);
  expect(guide).toContain("工作区约定");
  expect(sentTurns[0].blocks.join("\n")).toMatch(/所有角色共用[\s\S]*专家通用[\s\S]*甲课题专用/);
  expect(sentTurns[0].blocks.join("\n")).not.toContain("主聊专用");
  const anchor = (await host.call("getSnapshot", s)).messages.at(-1);
  await save("probe", "topic", "分支最新偏好");
  await host.call("branchSession", {
    ...s, messageId: anchor.id, mode: "public", aside: true, question: "旁问", clientOperationId: randomUUID(),
  });
  expect(sentTurns[1].blocks.join("\n")).toContain("分支最新偏好");
  expect(sentTurns[1].blocks.join("\n")).not.toContain("甲课题专用");
  const other = join(dir, "second");
  await mkdir(other);
  await send(await host.call("createSession", { topicId: "other", roleId: "probe" }, other));
  expect(sentTurns[2].blocks.join("\n")).toMatch(/所有角色共用[\s\S]*专家通用/);
  expect(sentTurns[2].blocks.join("\n")).not.toMatch(/甲课题专用|分支最新偏好|主聊专用/);
  await host.syncRoles({ revision: 2, sources: [] });
  await expect(preview("probe")).rejects.toThrow(/停用/);
});

it("真实聊天子进程只使用主窗口经内核登记的目录，拒绝伪造角色和失效课题", async () => {
  const sender = { isDestroyed: () => false, mainFrame: {}, send: vi.fn() };
  const event = { sender, senderFrame: sender.mainFrame };
  const user = join(dir, "ipc");
  const mark = join(root, ".dashbear", "topic-auth.json");
  await mkdir(join(root, ".dashbear"));
  await writeFile(mark, JSON.stringify({
    protocol: "dashbear-topic-auth/v1", topicId, workspaceRoot: root, status: "active",
    managedBy: "dashbear-research-kernel", nonce: "test", issuedAt: new Date().toISOString(),
  }));
  let handler!: Function;
  const shutdown = registerChat({
    app: { getPath: () => user },
    ipcMain: { handle: (_channel: string, fn: Function) => { handler = fn; } },
  }, () => ({ webContents: sender }), async () => ({ id: topicId, status: "active", workspaceRoot: root }));
  try {
    const forged = { ...core, cwd: dir, topicRoot: dir, path: join(dir, "SOUL.md") };
    const { global, topic } = await handler(event, "readSouls", forged);
    expect((await handler(event, "readSouls", { roleId: "core", cwd: dir })).topic).toBeUndefined();
    expect(global.path.startsWith(join(user, "workbench"))).toBe(true);
    expect(topic.path.startsWith(join(root, ".dashbear"))).toBe(true);
    const write = { ...forged, scope: "topic", expectedVersion: topic.version, text: "只写登记课题" };
    await handler(event, "saveSoul", write);
    expect(await readFile(topic.path, "utf8")).toBe(write.text);
    const detailed = await handler(event, "previewRole", { ...forged, provider: "codex", detailed: true });
    expect(detailed.text).not.toContain(write.text);
    expect(detailed.additions.find((a: any) => a.id === "soul").text).toContain(write.text);
    await expect(handler(event, "readSouls", { ...core, roleId: "unknown" })).rejects.toThrow(/停用/);
    await expect(handler(event, "readSouls", { ...core, topicId: "" })).rejects.toThrow(/登记/);
    await expect(handler(event, "saveSoul", { ...write, topicId: undefined })).rejects.toThrow(/课题/);
    await expect(handler({ ...event, senderFrame: {} }, "readSouls", core)).rejects.toThrow(/入口/);
    await writeFile(mark, "{}");
    for (const op of ["readSouls", "saveSoul", "previewRole"])
      await expect(handler(event, op, write)).rejects.toThrow(/登记/);
  } finally {
    await shutdown();
  }
});

it("在指导中心查看空课题和偏好不创建会话，合并预览与热连接投递一致", async () => {
  const lookup = { topicId, existingOnly: true };
  expect(await host.call("listBotSessions", lookup, root)).toEqual({ bot: null, sessions: [] });
  const prefix = await preview("core");
  await save("core", "shared", "共同偏好 A");
  await save("core", "global", "主聊偏好");
  await save("core", "topic", "本题偏好");
  const files = await host.call("readSouls", core, root);
  expect(files.merged).toMatch(/共同偏好 A[\s\S]*主聊偏好[\s\S]*本题偏好/);
  expect(await preview("core")).toBe(prefix);
  expect(connections).toHaveLength(0);
  expect(host.j.db.prepare("SELECT COUNT(*) AS n FROM sessions").get().n).toBe(0);
  const s = await home();
  expect((await host.call("listBotSessions", lookup, root)).bot.homeChatId).toBe(s.sessionId);
  await send(s);
  expect(sentTurns.at(-1)!.blocks.join("")).toContain(files.merged);
  await send(s);
  expect(sentTurns.at(-1)!.blocks.join("")).not.toContain("共同偏好");
  await save("core", "shared", "共同偏好 B");
  await send(s);
  expect(sentTurns.at(-1)!.blocks.join("")).toMatch(/已更新[\s\S]*共同偏好 B/);
  expect(connections).toHaveLength(1);
  const general = await host.call("createSession", { topicId, roleId: "general" }, root);
  await send(general);
  const text = sentTurns.at(-1)!.blocks.join("");
  expect(text).toContain("共同偏好 B");
  expect(text).not.toMatch(/主聊偏好|本题偏好/);
  await save("core", "shared", "");
  await send(general);
  expect(sentTurns.at(-1)!.blocks.join("")).toContain("SOUL.md 已清空");
  await send(s);
  expect(sentTurns.at(-1)!.blocks.join("")).toContain("本题偏好");
  expect(sentTurns.at(-1)!.blocks.join("")).not.toContain("共同偏好 B");
});
