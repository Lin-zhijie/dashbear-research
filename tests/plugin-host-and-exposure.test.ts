import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { syncTopicAgentsBlock } from "../src/application/agent-attachment-sync.js";
import { startTestKernel, structuredContent, type TestKernel } from "./helpers.js";

const FAKE_MANIFEST = {
  id: "fake",
  displayName: "测试插件",
  standaloneName: "Fake",
  version: "0.0.1",
  description: "宿主层单测用的假插件",
  workspaceDir: "fake",
  uiIcon: "box",
  standaloneCommand: "node dist/entry.js",
  layer1: {
    title: "测试插件（Fake）",
    coverage: "假插件覆盖范围描述。",
    triggerScenarios: ["假插件触发场景"],
    assetLocation: "<课题工作区>/fake/",
    bootstrapTool: 'fake_get_guidance(category="bootstrap")',
    tools: ["fake_probe"],
  },
};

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
    "        { title: '假插件探针', description: '宿主层单测用的假插件工具。' },",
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

async function writeFakePlugin(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "dashbear-plugin-host-"));
  const dir = path.join(root, "fake");
  await fs.mkdir(path.join(dir, "dist"), { recursive: true });
  await fs.writeFile(
    path.join(dir, "dashbear-plugin.json"),
    JSON.stringify({ schemaVersion: 1, ...FAKE_MANIFEST, entry: "./dist/entry.js" }, null, 2),
    "utf8",
  );
  await fs.writeFile(path.join(dir, "dist", "entry.js"), fakeEntrySource(), "utf8");
  return root;
}

describe("PluginHost 动态启停与对称式独立四层暴露", () => {
  let kernel: TestKernel | undefined;
  let pluginRoot: string | undefined;

  afterEach(async () => {
    await kernel?.close();
    kernel = undefined;
    if (pluginRoot) await fs.rm(pluginRoot, { recursive: true, force: true });
    pluginRoot = undefined;
  });

  it("无插件路径时仅暴露 15 个主干 MCP 工具且 AGENTS.md 受管区块无插件段", async () => {
    kernel = await startTestKernel();

    const listed = await kernel.client.listTools();
    expect(listed.tools).toHaveLength(15);
    expect(listed.tools.every(t => t.name.startsWith("research_"))).toBe(true);

    const created = structuredContent<{ topic: { id: string; title: string; workspaceRoot: string } }>(
      await kernel.client.invoke({
        name: "research_create_topic",
        arguments: {
          title: "纯核心课题",
          goal: "验证插件缺席时四层零残留",
          workspaceRoot: kernel.workspaceA,
          idempotencyKey: "core-only-topic-1",
        },
      }),
    );
    const topicRecord = kernel.database.connection
      .prepare("SELECT * FROM topics WHERE id = ?")
      .get(created.topic.id) as { id: string; title: string; workspace_root: string };

    await syncTopicAgentsBlock(
      {
        id: topicRecord.id,
        title: topicRecord.title,
        goal: "",
        workspaceRoot: topicRecord.workspace_root,
        workspaceKey: topicRecord.workspace_root,
        status: "active",
        version: 1,
        owner: { id: "agent-a", kind: "external-agent" },
        preferences: {},
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      kernel.pluginHost,
    );

    const agentsContent = await fs.readFile(path.join(kernel.workspaceA, "AGENTS.md"), "utf8");
    expect(agentsContent).toContain("MCP 工具清单");
    expect(agentsContent).not.toContain("已挂载能力插件");
    expect(agentsContent).not.toContain("fake_probe");
  });

  it("配置路径下的假插件启用时向外部暴露 16 个工具，共享文件不展开专业指引", async () => {
    pluginRoot = await writeFakePlugin();
    kernel = await startTestKernel({ pluginPaths: [pluginRoot] });

    const listed = await kernel.client.listTools();
    expect(listed.tools).toHaveLength(16);
    expect(listed.tools.some(t => t.name === "fake_probe")).toBe(true);

    await syncTopicAgentsBlock(
      {
        id: "top_00000000-0000-4000-8000-000000000001",
        title: "含插件课题",
        goal: "",
        workspaceRoot: kernel.workspaceA,
        workspaceKey: kernel.workspaceA,
        status: "active",
        version: 1,
        owner: { id: "agent-a", kind: "external-agent" },
        preferences: {},
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      kernel.pluginHost,
    );

    const agentsContent = await fs.readFile(path.join(kernel.workspaceA, "AGENTS.md"), "utf8");
    expect(agentsContent).toContain("外部 AI 客户端");
    expect(agentsContent).toContain("已为你分配席位与工具");
    expect(agentsContent).toContain("请先调用一次");
    expect(agentsContent).not.toContain("测试插件（Fake）");
    expect(agentsContent).not.toContain("假插件触发场景");
    expect(agentsContent).not.toContain("fake_get_guidance");

    // 验证主干 bootstrap 返回体动态包含轻量 plugins 发现清单（不写死在哲学正文或共享 AGENTS.md 中）
    const bootRes = await kernel.client.callTool({
      name: "research_get_guidance",
      arguments: { category: "bootstrap" },
    });
    const bootData = JSON.parse((bootRes.content as Array<{ text: string }>)[0]!.text);
    expect(bootData.plugins).toEqual([
      expect.objectContaining({
        id: "fake",
        displayName: "测试插件",
        bootstrapTool: 'fake_get_guidance(category="bootstrap")',
      }),
    ]);
    expect(bootData.access?.doctor).toBe("dashbear doctor --json");
  });
});
