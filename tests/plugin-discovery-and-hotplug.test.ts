import { createRequire } from "node:module";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { syncTopicAgentsBlock } from "../src/application/agent-attachment-sync.js";
import { discoverPluginDescriptors, loadDiscoveredPlugin } from "../src/application/plugin-discovery.js";
import { connectTestClient, structuredContent, TOKEN_A, startTestKernel, type TestKernel } from "./helpers.js";

// 发现层只用临时目录里的假插件：主仓库不含任何具体插件。
const FAKE_MANIFEST = {
  id: "fake",
  displayName: "测试插件",
  standaloneName: "Fake",
  version: "0.0.1",
  description: "发现层单测用的假插件",
  workspaceDir: "fake",
  uiIcon: "box",
  standaloneCommand: "node dist/entry.js",
  layer1: {
    title: "测试插件（Fake）",
    coverage: "仅用于单测。",
    assetLocation: "<课题工作区>/fake/",
    bootstrapTool: "fake_get_guidance",
    tools: ["fake_probe"],
  },
};

function registration(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 1,
    ...FAKE_MANIFEST,
    entry: "./dist/entry.js",
    ...overrides,
  };
}

function fakeEntrySource(): string {
  const snapshot = {
    pluginId: "fake",
    pluginTitle: "Fake",
    bootstrapTool: "fake_get_guidance",
    philosophy: "",
    instructions: [],
    categories: [],
    entries: [],
  };
  return [
    "export async function createDashBearPlugin(options = {}) {",
    "  return {",
    "    manifest: " + JSON.stringify(FAKE_MANIFEST) + ",",
    "    registerMcpTools(server) {",
    "      server.registerTool(",
    "        'fake_probe',",
    "        { title: '假插件探针', description: '发现层单测用的假插件工具。' },",
    "        async () => ({ content: [{ type: 'text', text: 'ok' }] }),",
    "      );",
    "    },",
    "    async getGuidanceSnapshot() {",
    "      return " + JSON.stringify(snapshot) + ";",
    "    },",
    "    async handleBridgeAction() { return { ok: true, sawOptions: options }; },",
    "    async checkRuntime() { return []; },",
    "  };",
    "}",
  ].join("\n");
}

let tempRoot: string | undefined;
let kernel: TestKernel | undefined;

afterEach(async () => {
  await kernel?.close();
  kernel = undefined;
  if (tempRoot) await fs.rm(tempRoot, { recursive: true, force: true });
  tempRoot = undefined;
});

async function tempDir(): Promise<string> {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "dashbear-plugin-discovery-"));
  return tempRoot;
}

async function writePlugin(root: string, dirName: string, raw: unknown, entrySource?: string): Promise<string> {
  const dir = path.join(root, dirName);
  await fs.mkdir(path.join(dir, "dist"), { recursive: true });
  await fs.writeFile(
    path.join(dir, "dashbear-plugin.json"),
    typeof raw === "string" ? raw : JSON.stringify(raw, null, 2),
    "utf8",
  );
  if (entrySource) await fs.writeFile(path.join(dir, "dist", "entry.js"), entrySource, "utf8");
  return dir;
}

function topicRecord(workspaceRoot: string) {
  return {
    id: "top_00000000-0000-4000-8000-000000000002",
    title: "插件发现测试课题",
    goal: "",
    workspaceRoot, workspaceKey: workspaceRoot,
    status: "active" as const,
    version: 1,
    owner: { id: "agent-a", kind: "external-agent" as const },
    preferences: {},
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

describe("按配置路径发现插件", () => {
  it("未配置任何路径：零插件、零报错", async () => {
    const result = discoverPluginDescriptors();
    expect(result.plugins).toHaveLength(0);
    expect(result.diagnostics.filter(d => d.level === "error")).toHaveLength(0);
  });

  it("路径自身含清单：该路径就是一个插件", async () => {
    const root = await tempDir();
    await writePlugin(root, ".", registration(), fakeEntrySource());
    const result = discoverPluginDescriptors({ pluginPaths: [root] });
    expect(result.plugins).toHaveLength(1);
    expect(result.plugins[0]?.pluginDir).toBe(root);
  });

  it("路径不含清单：扫描其一级子目录", async () => {
    const root = await tempDir();
    await fs.mkdir(path.join(root, "not-a-plugin"), { recursive: true });
    await writePlugin(root, "fake", registration(), fakeEntrySource());
    const result = discoverPluginDescriptors({ pluginPaths: [root] });
    expect(result.plugins).toHaveLength(1);
    expect(path.basename(result.plugins[0]?.pluginDir ?? "")).toBe("fake");
  });

  it("路径不存在：只记诊断，不抛错", async () => {
    const root = await tempDir();
    const missing = path.join(root, "not-exist");
    const result = discoverPluginDescriptors({ pluginPaths: [missing] });
    expect(result.plugins).toHaveLength(0);
    expect(result.diagnostics.filter(d => d.level === "error")).toHaveLength(0);
    expect(result.diagnostics.some(d => d.pluginDir === missing)).toBe(true);
  });

  it("非法 JSON、非法 id 与缺字段：只记录诊断，不抛错", async () => {
    const root = await tempDir();
    await writePlugin(root, "broken-json", "{ not json");
    await writePlugin(root, "bad-id", registration({ id: "Bad_ID" }));
    await writePlugin(root, "missing-layer1", registration({ layer1: undefined }));
    const result = discoverPluginDescriptors({ pluginPaths: [root] });
    expect(result.plugins).toHaveLength(0);
    expect(result.diagnostics.filter(d => d.level === "error")).toHaveLength(3);
  });

  it("路径穿越的 entry 被拒绝", async () => {
    const root = await tempDir();
    await writePlugin(root, "escape", registration({ entry: "../outside.js" }));
    const result = discoverPluginDescriptors({ pluginPaths: [root] });
    expect(result.plugins).toHaveLength(0);
    expect(result.diagnostics.some(d => d.level === "error")).toBe(true);
  });

  it("重复 id 只保留首个并记录诊断", async () => {
    const root = await tempDir();
    await writePlugin(root, "a-first", registration());
    await writePlugin(root, "b-second", registration());
    const result = discoverPluginDescriptors({ pluginPaths: [root] });
    expect(result.plugins).toHaveLength(1);
    expect(path.basename(result.plugins[0]?.pluginDir ?? "")).toBe("a-first");
    expect(result.diagnostics.some(d => d.message.includes("重复"))).toBe(true);
  });

  it("入口未编译：仍被发现，只记 warning 诊断", async () => {
    const root = await tempDir();
    await writePlugin(root, "fake", registration());
    const result = discoverPluginDescriptors({ pluginPaths: [root] });
    expect(result.plugins).toHaveLength(1);
    expect(result.plugins[0]?.entryExists).toBe(false);
    expect(result.diagnostics.some(d => d.level === "warning")).toBe(true);
  });

  it("动态加载入口并调用 createDashBearPlugin", async () => {
    const root = await tempDir();
    await writePlugin(root, "fake", registration(), fakeEntrySource());
    const result = discoverPluginDescriptors({ pluginPaths: [root] });
    expect(result.plugins).toHaveLength(1);
    const descriptor = result.plugins[0];
    if (!descriptor) throw new Error("未发现假插件");
    const plugin = await loadDiscoveredPlugin(descriptor, { marker: 1 });
    expect(plugin.manifest.id).toBe("fake");
    expect(plugin.manifest.layer1.tools).toEqual(["fake_probe"]);
    const scope = { scopeId: "s", workspaceRoot: root, displayName: "s" };
    expect(await plugin.handleBridgeAction(scope, "noop", undefined)).toEqual({ ok: true, sawOptions: { marker: 1 } });
  });

  it("没有插件路径时大核只暴露 15 个主干 MCP 工具且 AGENTS 零插件残留", async () => {
    kernel = await startTestKernel();
    const listed = await kernel.client.listTools();
    expect(listed.tools).toHaveLength(15);
    expect(listed.tools.every(t => t.name.startsWith("research_"))).toBe(true);
    await syncTopicAgentsBlock(topicRecord(kernel.workspaceA), kernel.pluginHost);
    const agents = await fs.readFile(path.join(kernel.workspaceA, "AGENTS.md"), "utf8");
    expect(agents).toContain("MCP 工具清单");
    expect(agents).not.toContain("已挂载能力插件");
    expect(agents).not.toContain("fake_probe");
  });
});

function countingEntrySource(): string {
  return fakeEntrySource().replace(
    "export async function createDashBearPlugin(options = {}) {",
    [
      "export async function createDashBearPlugin(options = {}) {",
      "  globalThis.__dashbearFakeInstances = (globalThis.__dashbearFakeInstances ?? 0) + 1;",
    ].join("\n"),
  );
}

describe("插件路径热拔插：路径增删在下一个请求生效", () => {
  let countingRoot: string | undefined;

  afterEach(async () => {
    if (countingRoot) await fs.rm(countingRoot, { recursive: true, force: true });
    countingRoot = undefined;
    delete (globalThis as { __dashbearFakeInstances?: number }).__dashbearFakeInstances;
  });

  async function writeConfig(configPath: string, paths: readonly string[]): Promise<void> {
    await fs.writeFile(configPath, JSON.stringify({ plugins: { paths: [...paths] } }, null, 2), "utf8");
  }

  it("插件更新前内核使用装载时的目录，新实例的桌面和 AI 从同一份注册清单读取", async () => {
    const root = await tempDir();
    const ui = { mode: "iframe", distDir: "ui", entryHtml: "index.html" };
    const link = { kind: "map", label: "地图", extensions: [".svg"] };
    const pluginPaths = [root];
    await writePlugin(root, "fake", registration({ ui }), fakeEntrySource());
    kernel = await startTestKernel({ pluginPaths });
    const { createEmbeddedPlugins } = createRequire(import.meta.url)("../desktop/lib/embedded-plugins.cjs");
    const desktop = createEmbeddedPlugins();
    const links = async () => (await desktop.listPlugins(undefined, { pluginPaths }))[0].manifest.ui.links;
    try {
      desktop.observe({ state: "running", pid: 1 });
      expect(await links()).toBeUndefined();
      await writePlugin(root, "fake", registration({ ui: { ...ui, links: [link] } }));
      await kernel.pluginHost.reloadPluginPaths(pluginPaths);
      expect(kernel.pluginHost.enabledManifests()[0]?.ui?.links).toBeUndefined();
      await kernel.close();
      kernel = undefined;
      kernel = await startTestKernel({ pluginPaths });
      desktop.observe({ state: "running", pid: 2 });
      expect(kernel.pluginHost.enabledManifests()[0]?.ui?.links).toEqual([link]);
      expect(await links()).toEqual([link]);
      expect(await desktop.listPlugins(undefined, { pluginPaths: [] })).toEqual([]);
    } finally {
      desktop.observe({ state: "stopped" });
    }
  });

  it("从已装配的清单查询链接并生成地址，移除即失效，普通读取不附带目录", async () => {
    const root = await tempDir();
    const ui = { mode: "iframe", distDir: "ui", entryHtml: "index.html" };
    const link = { kind: "map", label: "地图", extensions: [".svg"] };
    for (const links of [[link, link], [{ ...link, extensions: ["../*"] }], [{ ...link, kind: "a/b" }]]) {
      await writePlugin(root, "fake", registration({ ui: { ...ui, links } }));
      expect(discoverPluginDescriptors({ pluginPaths: [root] }).plugins).toHaveLength(0);
    }
    await writePlugin(root, "fake", registration({ ui: { ...ui, links: [link] } }), fakeEntrySource());
    const configPath = path.join(root, "kernel-config.json");
    await writeConfig(configPath, [root]);
    kernel = await startTestKernel({ pluginConfigPath: configPath });
    const { client, workspaceA } = kernel;
    const { topic } = structuredContent<{ topic: { id: string } }>(await client.invoke({
      name: "research_create_topic", arguments: { workspaceRoot: workspaceA, idempotencyKey: "link-test-01" },
    }));
    const get = (link?: object) => client.callTool({ name: "research_get_topic", arguments: { topicId: topic.id, link } });
    expect((await get()).structuredContent).not.toHaveProperty("linkCatalog");
    const catalog = () => get({ type: "catalog" }).then(result => result.structuredContent);
    expect(await catalog()).toMatchObject({ linkCatalog: { plugins: [{ ...link, pluginId: "fake", workspaceDir: "fake" }] } });
    const views = ["overview", "tasks", "reports", "files", "git", "terminal", "plugin:fake"];
    const types = ["web", "file", "report", "run", "session", "plugin", "view"];
    const { linkCatalog: directory } = await catalog() as { linkCatalog: { usage: Record<string, string> } };
    expect(directory).toMatchObject({ types, views: views.map(view => ({ view })) });
    expect(Object.keys(directory.usage)).toEqual(types);
    expect(directory.usage.plugin).toContain("pluginId");
    expect(directory.usage.run).toContain("runId");
    const { common } = createRequire(import.meta.url)("../desktop/lib/chat/bot-context.cjs");
    for (const type of types) expect(common).toContain(`link={type:"${type}"`);
    for (const view of views) {
      expect(common).toContain(view.startsWith("plugin:") ? "plugin:<pluginId>" : view);
      expect((await get({ type: "view", view })).structuredContent).toMatchObject({
        link: { href: "dashbear://view/" + view.replace(":", "/") + "?topic=" + topic.id },
      });
    }
    expect((await get({ type: "view", view: "terminal", command: "run" })).isError).toBe(true);
    expect((await get({ type: "view", view: "sessions" })).isError).toBe(true);
    expect((await get({ type: "report", path: "reports/milestone" })).structuredContent).toMatchObject({
      link: { label: "重大报告", href: "dashbear://report/reports%2Fmilestone?topic=" + topic.id },
    });
    expect((await get({ type: "report", path: "runs/a" })).isError).toBe(true);
    const target = { type: "plugin", pluginId: "fake", kind: "map", key: "A/B" };
    expect((await get(target)).structuredContent).toMatchObject({
      link: { label: "地图", href: "dashbear://plugin/fake/map/A%2FB?topic=" + topic.id },
    });
    expect((await get({ type: "file", path: "../escape" })).isError).toBe(true);
    await writeConfig(configPath, []);
    expect(await catalog()).toMatchObject({ linkCatalog: { plugins: [] } });
    expect((await get({ type: "view", view: "plugin:fake" })).isError).toBe(true);
    expect((await get(target)).isError).toBe(true);
  });

  it("新增与移除路径：下一个请求的工具面即生效，无需重启内核", async () => {
    const root = await tempDir();
    await writePlugin(root, "fake", registration(), fakeEntrySource());
    const configPath = path.join(root, "kernel-config.json");
    await writeConfig(configPath, []);
    kernel = await startTestKernel({ pluginConfigPath: configPath });

    const before = await kernel.client.listTools();
    expect(before.tools).toHaveLength(15);

    await writeConfig(configPath, [root]);
    const added = await kernel.client.listTools();
    expect(added.tools).toHaveLength(16);
    expect(added.tools.some(tool => tool.name === "fake_probe")).toBe(true);
    const second = await connectTestClient(kernel.running.endpoint, TOKEN_A);
    try { expect((await second.listTools()).tools).toEqual(added.tools); }
    finally { await second.close(); }

    await writeConfig(configPath, []);
    const removed = await kernel.client.listTools();
    expect(removed.tools).toHaveLength(15);
    expect(removed.tools.some(tool => tool.name === "fake_probe")).toBe(false);
  });

  it("配置不可解析时保留当前工具面，修复后按新路径生效", async () => {
    const root = await tempDir();
    await writePlugin(root, "fake", registration(), fakeEntrySource());
    const configPath = path.join(root, "kernel-config.json");
    await writeConfig(configPath, [root]);
    kernel = await startTestKernel({ pluginConfigPath: configPath });

    const before = await kernel.client.listTools();
    expect(before.tools).toHaveLength(16);

    await fs.writeFile(configPath, "{ not json", "utf8");
    const broken = await kernel.client.listTools();
    expect(broken.tools).toHaveLength(16);
    expect(broken.tools.some(tool => tool.name === "fake_probe")).toBe(true);

    await writeConfig(configPath, []);
    const fixed = await kernel.client.listTools();
    expect(fixed.tools).toHaveLength(15);
  });

  it("路径未变不重复实例化；移除后重新加入复用同一实例", async () => {
    countingRoot = await fs.mkdtemp(path.join(os.tmpdir(), "dashbear-plugin-counting-"));
    const dir = path.join(countingRoot, "fake");
    await fs.mkdir(path.join(dir, "dist"), { recursive: true });
    await fs.writeFile(path.join(dir, "dashbear-plugin.json"), JSON.stringify(registration(), null, 2), "utf8");
    await fs.writeFile(path.join(dir, "dist", "entry.js"), countingEntrySource(), "utf8");
    const counter = globalThis as { __dashbearFakeInstances?: number };
    counter.__dashbearFakeInstances = 0;
    kernel = await startTestKernel({ pluginPaths: [countingRoot] });

    expect(counter.__dashbearFakeInstances).toBe(1);

    const unchanged = await kernel.pluginHost.reloadPluginPaths([countingRoot]);
    expect(unchanged.changed).toBe(false);
    expect(counter.__dashbearFakeInstances).toBe(1);

    const removed = await kernel.pluginHost.reloadPluginPaths([]);
    expect(removed.changed).toBe(true);
    expect(removed.removed).toEqual(["fake"]);

    const restored = await kernel.pluginHost.reloadPluginPaths([countingRoot]);
    expect(restored.changed).toBe(true);
    expect(restored.added).toEqual(["fake"]);
    expect(counter.__dashbearFakeInstances).toBe(1);

    const listed = await kernel.client.listTools();
    expect(listed.tools.some(tool => tool.name === "fake_probe")).toBe(true);
  });
});
