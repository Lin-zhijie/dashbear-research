import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const load = createRequire(import.meta.url);
const { Host } = load("../desktop/lib/chat/host.cjs");
const { instructions, contextBlocks, resetDeltaState } = load("../desktop/lib/chat/bot-context.cjs");
const { prompt } = load("../desktop/lib/chat/page-context.cjs");

const topicId = "top_cache_guard";
let dir: string, root: string, pluginDir: string, host: any;
const connections: any[] = [];
const sentInputs: any[][] = [];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "dashbear-delta-cache-"));
  root = join(dir, "topic");
  pluginDir = join(dir, "plugin");
  await mkdir(root, { recursive: true });
  await mkdir(pluginDir, { recursive: true });
  await writeFile(join(pluginDir, "role.md"), "专家手册");
  connections.length = 0;
  sentInputs.length = 0;
  host = new Host(join(dir, "app"), undefined, (s: any, _: string, emit: Function) => {
    const adapter: any = {
      session: s,
      codex: true,
      async send(text: string) {
        const blocks = contextBlocks(adapter, text);
        sentInputs.push([...blocks, { type: "text", text }]);
        emit({ type: "text", delta: "ok" });
      },
      async close() {},
    };
    connections.push({ session: s, adapter });
    return adapter;
  });
});

afterEach(async () => {
  await host.close();
  await rm(dir, { recursive: true, force: true });
});

const send = (sessionId: string, text = "继续") =>
  host.call("sendMessage", { topicId, sessionId, text, clientOperationId: randomUUID() }, root);

it.each(["home", "parallel", "subchat"])("%s 的可链接工作台按界面发现，和角色、当前位置分别投递", async role => {
  const { bot } = await host.call("listBotSessions", topicId, root, "链接测试");
  const roleId = role === "subchat" ? "general" : "core";
  const sessionId = role === "home" ? bot.homeChatId : (await host.call("createSession", {
    topicId, roleId, parallel: role === "parallel",
  }, root)).sessionId;
  const source = (id: string, loaded: boolean, kinds: string[]) => ({
    pluginDir, ready: false, loaded, manifest: {
      id, displayName: id + "台", workspaceDir: id, version: "1", layer1: { bootstrapTool: id + "_get_guidance" },
      ui: { mode: "iframe", links: kinds.map(kind => ({ kind, label: kind + "类型" })) },
    },
  });
  const panel = source("panel", true, []);
  const atlas = source("atlas", true, ["map", "layer"]);
  const bad = source("broken", false, ["lost"]);
  const links = () => sentInputs.at(-1)?.find(b => b.text.startsWith("【右栏插件链接目录】"))?.text.trimEnd();
  await host.syncRoles({ revision: 1, sources: [panel, atlas, bad] });
  await send(sessionId);
  const prefix = instructions(connections[0].session);
  const first = links();
  expect(prefix).not.toContain("atlas台");
  expect(first).toContain('"pluginId":"panel"');
  expect(first).toContain('"kinds":{"layer":"layer类型","map":"map类型"}');
  expect(first).not.toMatch(/broken|lost|pluginDir/);
  const preview = await host.call("previewRole", { roleId, topicId, sessionId, provider: "codex", detailed: true, systemOnly: true }, root);
  expect(preview.additions.find((item: any) => item.id === "links").text).toEqual(first);
  await host.syncRoles({ revision: 2, sources: [source("atlas", true, ["layer", "map"]), panel] });
  await send(sessionId);
  expect(links()).toBeUndefined();
  await host.syncRoles({ revision: 3, sources: [atlas] });
  await send(sessionId);
  expect(links()).toContain("atlas台");
  expect(links()).not.toContain("panel台");
  expect(connections).toHaveLength(1);
  expect(instructions(connections[0].session)).toBe(prefix);
  resetDeltaState(connections[0].adapter);
  await send(sessionId);
  expect(links()).toContain("atlas台");
  await host.syncRoles({ revision: 4, sources: [] });
  await send(sessionId);
  expect(links()).toMatch(/\n\[\]$/);
  await send(sessionId);
  expect(links()).toBeUndefined();
});

it("启停外部插件不重连课题 Bot、不改系统前缀，仅下一轮追加一次可委派角色目录增量块", async () => {
  const { bot } = await host.call("listBotSessions", topicId, root, "测试课题");
  await send(bot.homeChatId, "第一轮");
  const prefixBefore = instructions(connections[0].session);
  expect(prefixBefore).toContain('link={type:"report"');
  expect(prefixBefore).toContain("dashbear://report/");
  expect(connections).toHaveLength(1);
  expect(sentInputs[0].some((b) => b.text.includes("【可委派角色目录"))).toBe(true);

  await send(bot.homeChatId, "第二轮");
  expect(connections).toHaveLength(1);
  // 未变化时零冗余增量块
  expect(sentInputs[1]).toEqual([{ type: "text", text: "第二轮" }]);

  // 动态新增一个外部插件，不应重连课题 Bot，也不改写系统前缀
  await host.syncRoles({
    revision: 1,
    sources: [{
      pluginDir, ready: true, manifest: {
        id: "probe", displayName: "核验台", workspaceDir: "probe", version: "1",
        layer1: { bootstrapTool: 'probe_get_guidance(category="bootstrap")' },
        expert: { name: "核验专家", description: "查证材料", instructions: "role.md", icon: "missing.png" },
      },
    }],
  });
  await send(bot.homeChatId, "第三轮");
  expect(connections).toHaveLength(1);
  expect(instructions(connections[0].session)).toBe(prefixBefore);
  expect(sentInputs[2][0].text).toContain("【可委派角色目录已更新");
  expect(sentInputs[2][0].text).toContain("核验专家");

  // 压缩后重置 delta 状态，下一轮自动补发最新快照
  resetDeltaState(connections[0].adapter);
  await send(bot.homeChatId, "压缩后");
  expect(sentInputs[3]!.some((b) => b.text.includes("【可委派角色目录"))).toBe(true);
  await send(bot.homeChatId, "压缩后的下一轮");
  expect(sentInputs[4]).toEqual([{ type: "text", text: "压缩后的下一轮" }]);
});

it("通用子会话增删或切换关联 Run 不重连、不改系统前缀，仅增量发送最新工作区清单", async () => {
  const run1 = { id: "run_one", topicId, status: "active", directoryPath: join(root, "runs", "change", "one") };
  const run2 = { id: "run_two", topicId, status: "active", directoryPath: join(root, "runs", "change", "two") };
  for (const r of [run1, run2]) {
    await mkdir(r.directoryPath, { recursive: true });
    await writeFile(join(r.directoryPath, "run.json"), JSON.stringify(r));
  }
  host.lookupRun = vi.fn(async (_t: string, id: string) => [run1, run2].find((r) => r.id === id));

  const worker = await host.call("createSession", { topicId, roleId: "general", runIds: [run1.id] }, root);
  await send(worker.sessionId, "开工");
  const prefixBefore = instructions(connections[0].session);
  expect(connections).toHaveLength(1);
  expect(sentInputs[0].some((b) => b.text.includes("【工作区清单】") && b.text.includes("run_one"))).toBe(true);

  await send(worker.sessionId, "继续");
  expect(sentInputs[1]).toEqual([{ type: "text", text: "继续" }]);

  // 关联第二个 Run 并切换 currentRunId：通用会话零重连、前缀逐字节不变
  await host.call("setSessionRuns", { topicId, sessionId: worker.sessionId, runIds: [run1.id, run2.id], currentRunId: run2.id }, root);
  await send(worker.sessionId, "切任务");
  expect(connections).toHaveLength(1);
  expect(instructions(connections[0].session)).toBe(prefixBefore);
  expect(sentInputs[2][0].text).toContain("【工作区清单已更新");
  expect(sentInputs[2][0].text).toContain('"currentRunId":"run_two"');
});

it("页面派工 dispatch 使用独立派工头，不再误标为页面提问", () => {
  const ref = { key: "k", title: "文档", path: "a.md" };
  const dispatched = prompt(ref, "dispatch", "完成核对");
  expect(dispatched).toContain("【本轮为派发给你的独立执行任务】");
  expect(dispatched).not.toContain("这是工作台页面内的提问");
  const consulted = prompt(ref, "consult", "核实事实");
  expect(consulted).toContain("【本轮为事实咨询】");
  const pageAsked = prompt(ref, "send", "解释这段");
  expect(pageAsked).toContain("【页面提问】");
});
