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
let dir: string, root: string, host: any, release: () => void;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "dashbear-soul-"));
  root = join(dir, "topic");
  await mkdir(root);
  connections.length = 0;
  host = new Host(join(dir, "workbench"), undefined, (s: any, _: string, emit: Function) => {
    connections.push(s);
    return {
      async send(text: string) {
        if (text === "等待") await new Promise<void>((resolve) => { release = resolve; });
        emit({ type: "text", delta: "答复" });
      },
      async close() {},
    };
  });
});

afterEach(async () => {
  await host.close();
  await rm(dir, { recursive: true, force: true });
});

async function save(roleId: string, scope: "global" | "topic", text: string) {
  const request = { roleId, topicId };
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

it("预览与真实投递使用同一角色和两层偏好，普通消息不保存偏好副本", async () => {
  const role = (await host.call("listRoles")).find((r: any) => r.id === "core");
  await save("core", "global", "全局密文甲");
  const layers = await save("core", "topic", "课题密文乙");
  const config = await preview("core");
  const result = await details("core");
  checkSections(result, ["common", "delegation", "manual", "page", "globalSoul", "topicSoul"]);
  expect(result.text).toBe(config);
  const system = await host.call("previewRole", { roleId: "core", topicId, provider: "codex", detailed: true, systemOnly: true }, root);
  checkSections(system, ["common", "delegation", "manual", "page"]);
  expect(system.sections).toEqual(result.sections.slice(0, -2));
  expect(JSON.stringify(system)).not.toMatch(/全局密文甲|课题密文乙|globalSoul|topicSoul/);
  expect(result.text.match(/以下 SOUL\.md/g)).toHaveLength(1);
  expect(result.sections[1].text).toContain("原生子 Agent");
  expect(config).toContain(role.instructions);
  expect(config.indexOf(role.instructions)).toBeLessThan(config.indexOf("全局密文甲"));
  expect(config).toMatch(/以课题 SOUL\.md 为准[\s\S]*全局密文甲[\s\S]*课题密文乙/);
  expect(await host.call("previewRole", { roleId: "core", provider: "other" })).not.toContain("课题密文乙");
  expect(connections).toHaveLength(0);
  expect(host.j.db.prepare("SELECT COUNT(*) AS n FROM sessions").get().n).toBe(0);
  const s = await home();
  expect(await details("core", s.sessionId)).toEqual(result);
  await send(s);
  const conn = connections[0];
  expect(instructions(conn)).toBe(config);
  const claude = { ...conn, role: s.role, topicId, provider: "claude" };
  expect(claudeOptions(claude).systemPrompt.append).toBe(await preview("core", "claude"));
  const acp = { session: { ...claude, provider: "dsh" } };
  const acpFirst = contextBlocks(acp, "正文");
  expect(acpFirst[0].text).toContain(await preview("core", "other"));
  expect(acpFirst[1].text).toContain("可委派角色目录");
  expect(contextBlocks(acp, "继续")).toEqual([]);
  await send(s);
  expect(connections).toHaveLength(1);
  expect(conn.guidance.souls.global.version).toBe(layers.global.version);
  expect(conn.guidance.souls.topic.version).toBe(layers.topic.version);
  for (const table of ["messages", "sessions"]) {
    const rows = JSON.stringify(host.j.db.prepare("SELECT data FROM " + table).all());
    expect(rows).not.toContain("密文");
    expect(rows).not.toContain(JSON.stringify(layers.global.path));
    expect(rows).not.toContain(JSON.stringify(layers.topic.path));
  }
});

it("按来源保留完整原文，手册和偏好中的同名标题不产生额外分段", async () => {
  const manual = "自定义手册\n\n## 共同指导\n" + "字".repeat(15000) + "\n\n## 工作区与交付";
  const role = (await host.call("listRoles")).find((r: any) => r.id === "general");
  await host.call("saveRole", { roleId: role.id, instructions: manual, expectedVersion: role.version });
  await save(role.id, "global", "  ");
  await save(role.id, "topic", "## 共同指导\r\n只属于课题\r\n");
  await writeFile(join(root, "AGENTS.md"),
    "<!-- DASHBEAR:AGENTS:BEGIN version=1 -->\n受管段\n<!-- DASHBEAR:AGENTS:END -->\n用户部分");
  const result = await details(role.id);
  checkSections(result, ["common", "delegation", "manual", "userRules", "topicSoul"]);
  expect(result.sections[2].text).toBe(manual);
  expect(result.sections[3].text).toBe("## 工作区用户约定\n用户部分");
  expect(result.sections[4].text).toMatch(/^以下 SOUL\.md.*\n\n【课题 SOUL\.md】\n## 共同指导\r\n只属于课题\r\n$/);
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
  await writeFile(join(directoryPath, "run.json"), JSON.stringify({ ...run, status: "archived" }));
  const next = await details(request.roleId, s.sessionId);
  expect(next.additions.find((a: any) => a.id === "manifest").text).not.toMatch(/run_preview|表\.csv/);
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

it("进行中的会话使用原快照，队列下一轮、外部编辑、清空和手册更新只在版本变化时重连", async () => {
  const s = await home();
  const role = (await host.call("listRoles")).find((r: any) => r.id === "core");
  const first = await send(s, "等待");
  const active = host.live.get(s.sessionId);
  await host.call("queueMessage", {
    ...s, action: "add", turnId: first.turnId, version: 0, text: "下一条", clientOperationId: randomUUID(),
  });
  const { topic } = await save("core", "topic", "偏好一");
  expect(active.active()).toBe(true);
  expect(instructions(active.connection)).not.toContain("偏好一");
  release();
  await vi.waitFor(() => expect(connections).toHaveLength(2));
  expect(instructions(connections[1])).toContain("偏好一");
  await writeFile(topic.path, "偏好二");
  await send(s);
  expect(instructions(connections[2])).toContain("偏好二");
  await writeFile(topic.path, "偏好二");
  await send(s);
  expect(connections).toHaveLength(3);
  await save("core", "topic", "");
  await send(s);
  expect(connections[3].guidance.souls.topic).toMatchObject({ exists: true, text: "" });
  expect(instructions(connections[3])).not.toMatch(/偏好二|【课题 SOUL.md】/);
  await host.call("saveRole", { roleId: "core", instructions: "本机手册", expectedVersion: role.version });
  await send(s);
  expect(instructions(connections[4])).toContain("本机手册");
  expect(new Set(connections.map((s) => s.guidance.version)).size).toBe(5);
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
  await save("core", "global", "主聊专用");
  await save("probe", "global", "专家通用");
  await save("probe", "topic", "甲课题专用");
  await mkdir(join(root, "AGENTS.md"));
  expect((await details("core")).additions.find((a: any) => a.id === "experts")?.text).toContain("第四专家");
  const partial = await details("probe");
  expect(partial.warning).toContain("AGENTS.md");
  checkSections(partial, ["common", "delegation", "manual", "globalSoul", "topicSoul"]);
  expect(await preview("probe")).toMatch(/probe_get_guidance[\s\S]*专家手册[\s\S]*甲课题专用/);
  expect(await preview("general")).not.toMatch(/专家通用|甲课题专用|主聊专用/);
  await rm(join(root, "AGENTS.md"), { recursive: true });
  await writeFile(join(root, "AGENTS.md"), "工作区约定");
  const s = await host.call("createSession", { topicId, roleId: "probe" }, root);
  const result = await details("probe", s.sessionId);
  checkSections(result, ["common", "delegation", "manual", "userRules", "globalSoul", "topicSoul"]);
  expect(await readdir(root)).not.toContain("library");
  await send(s);
  const guide = instructions(connections[0]);
  expect(guide).toBe(result.text);
  expect(guide).toMatch(/工作区约定[\s\S]*专家通用[\s\S]*甲课题专用/);
  expect(guide).not.toContain("主聊专用");
  const anchor = (await host.call("getSnapshot", s)).messages.at(-1);
  await save("probe", "topic", "分支最新偏好");
  await host.call("branchSession", {
    ...s, messageId: anchor.id, mode: "public", aside: true, question: "旁问", clientOperationId: randomUUID(),
  });
  expect(instructions(connections[1])).toContain("分支最新偏好");
  expect(instructions(connections[1])).not.toContain("甲课题专用");
  const other = join(dir, "second");
  await mkdir(other);
  await send(await host.call("createSession", { topicId: "other", roleId: "probe" }, other));
  expect(instructions(connections[2])).toContain("专家通用");
  expect(instructions(connections[2])).not.toMatch(/甲课题专用|分支最新偏好|主聊专用/);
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
    expect(await handler(event, "previewRole", { ...forged, provider: "codex" })).toContain(write.text);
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
