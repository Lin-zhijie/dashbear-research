import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { GuidanceService } from "../src/application/guidance-service.js";
import {
  BUILTIN_PHILOSOPHY_ENTRY_ID,
  GLOBAL_GUIDANCE_FLOW_TOPIC_ID,
  isBuiltinGuidanceEntryId,
  type CustomL4Rule,
  type GuidanceFlowResult,
  type InstructionRule,
} from "../src/domain/guidance.js";
import type { CallerIdentity, TopicTrace } from "../src/domain/types.js";
import { KernelDatabase } from "../src/storage/database.js";
import { GuidanceRepository } from "../src/storage/guidance-repository.js";
import {
  connectTestClient,
  startTestKernel,
  structuredContent,
  TOKEN_A,
  TOKEN_B,
  TOKEN_UI,
  type TestKernel,
} from "./helpers.js";

let kernel: TestKernel | undefined;
const tempRoots: string[] = [];

const ui: CallerIdentity = { id: "ui-admin", kind: "user-ui" };
const agentA: CallerIdentity = { id: "agent-alpha", kind: "external-agent" };
const agentB: CallerIdentity = { id: "agent-beta", kind: "dsh-session" };
const trace: TopicTrace = { traceId: "test-trace", step: () => undefined };

afterEach(async () => {
  await kernel?.close();
  kernel = undefined;
  while (tempRoots.length > 0) {
    await fs.rm(tempRoots.pop()!, { recursive: true, force: true });
  }
});

describe("Guidance Engine: manifest sync, override/reset, and real-time flow", () => {
  it("keeps legacy previews out of the AI window and topic counts without erasing history", async () => {
    kernel = await startTestKernel();
    const service = kernel.guidanceService;
    const repository = new GuidanceRepository(kernel.database.connection);
    const bootstrap = { category: "bootstrap", entryIds: [] };
    await service.query(agentA, { ...bootstrap, topicId: "research" }, trace);
    // Reusing an ID simulates a caller changing kind. Only the authenticated kind identifies a preview.
    const preview = { ...ui, id: agentA.id };
    await service.query(preview, { ...bootstrap, topicId: "preview" }, trace);
    await service.query(agentA, { ...bootstrap, entryId: "gent_wf_code_change" }, trace);
    const reads = repository.listRecentQueries();
    expect(reads.map(row => row.topicId)).toEqual(["research", "research"]);
    const latest = reads[0]!;
    for (const [id, category] of ["entry", "bootstrap", "admin"].entries()) {
      repository.insertQuery({
        ...latest, id: `legacy-${id}`, category, callerKind: "user-ui", topicId: "preview",
      });
    }
    const flow = await service.getGuidanceFlow(ui, { limit: 1, callerId: agentA.id }, trace);
    expect(flow.events).toMatchObject([{ callerId: agentA.id, mode: "entry", topicId: "research" }]);
    expect(flow.topics).toMatchObject([{ topicId: "research", queryCount: 2 }]);
    expect(repository.listRecentQueries()).toHaveLength(5);
    expect(repository.listTopicQueryStats({})).toContainEqual(expect.objectContaining({
      topicId: "preview", queryCount: 3,
    }));
  });

  it("syncs multi-entry manifest.json idempotently without overwriting user-edited categories or overridden entries", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "dashbear-guidance-manifest-"));
    tempRoots.push(root);
    const seedDir = path.join(root, "seeds");
    await fs.mkdir(path.join(seedDir, "usage"), { recursive: true });
    await fs.mkdir(path.join(seedDir, "workflows"), { recursive: true });

    const philosophyPath = path.join(seedDir, "work-philosophy.md");
    await fs.writeFile(philosophyPath, "# DashBear 核心行动总纲\n\n精简版总纲 v1。\n", "utf8");
    await fs.writeFile(
      path.join(seedDir, "usage", "narrative-reporting.md"),
      "# 自由叙事汇报指南\n\n先讲清前因后果。\n",
      "utf8",
    );
    await fs.writeFile(
      path.join(seedDir, "workflows", "code-change.md"),
      "# 工程代码正式改动\n\n最小化变更与验证。\n",
      "utf8",
    );
    await fs.writeFile(
      path.join(seedDir, "manifest.json"),
      JSON.stringify({
        schemaVersion: 1,
        categories: [
          {
            id: "gcat_dashbear_usage",
            slug: "dashbear_usage",
            title: "DashBear 使用与产出规范",
            description: "如何用好 DashBear 并产出高质量汇报。",
            useWhen: "使用 DashBear 或交付产物前读取。",
            taskTypes: ["general"],
            priority: 110,
          },
          {
            id: "gcat_workflow",
            slug: "workflow",
            title: "任务流程 Playbook",
            description: "不同科研任务的端到端执行手册。",
            useWhen: "开始对应类型任务时按需读取。",
            taskTypes: ["workflow"],
            priority: 105,
          },
        ],
        entries: [
          {
            id: BUILTIN_PHILOSOPHY_ENTRY_ID,
            categoryId: "gcat_dashbear_usage",
            slug: "work-philosophy",
            title: "DashBear 核心行动总纲",
            summary: "DashBear 定位、Run 选择与工具速查。",
            file: "work-philosophy.md",
            taskTypes: ["general"],
            stages: [],
            artifactTypes: [],
            triggers: ["开始任务"],
            prerequisites: [],
            acceptanceChecks: ["结论有依据"],
          },
          {
            id: "gent_usage_narrative_report",
            categoryId: "gcat_dashbear_usage",
            slug: "narrative-reporting",
            title: "Run 自由叙事汇报指南",
            summary: "写 Run README.md 汇报前读取。",
            file: "usage/narrative-reporting.md",
            taskTypes: ["general"],
            stages: ["reporting"],
            artifactTypes: ["markdown"],
            triggers: ["写 README"],
            prerequisites: [],
            acceptanceChecks: ["非填空式汇报"],
          },
          {
            id: "gent_wf_code_change",
            categoryId: "gcat_workflow",
            slug: "code-change",
            title: "工程代码正式改动 Playbook",
            summary: "修改正式代码或配置时读取。",
            file: "workflows/code-change.md",
            taskTypes: ["code_change"],
            stages: ["implementation"],
            artifactTypes: ["patch"],
            triggers: ["正式代码改动"],
            prerequisites: [],
            acceptanceChecks: ["测试通过"],
            workflowKey: "code-change",
          },
        ],
      }, null, 2),
      "utf8",
    );

    const database = await KernelDatabase.open(path.join(root, "kernel.sqlite3"));
    database.initialize();
    const repository = new GuidanceRepository(database.connection);
    const service = new GuidanceService(database, { philosophyPath });

    await service.initialize();

    const usageCat = repository.findCategoryById("gcat_dashbear_usage");
    const wfCat = repository.findCategoryById("gcat_workflow");
    expect(usageCat?.slug).toBe("dashbear_usage");
    expect(usageCat?.priority).toBe(110);
    expect(wfCat?.slug).toBe("workflow");
    expect(wfCat?.priority).toBe(105);

    const philo = repository.findEntryById(BUILTIN_PHILOSOPHY_ENTRY_ID)!;
    const narrative = repository.findEntryById("gent_usage_narrative_report")!;
    const codeChange = repository.findEntryById("gent_wf_code_change")!;
    expect(philo.categoryId).toBe("gcat_dashbear_usage");
    expect(philo.builtin).toBe(true);
    expect(narrative.builtin).toBe(true);
    expect(codeChange.builtin).toBe(true);
    expect(isBuiltinGuidanceEntryId("gent_usage_narrative_report")).toBe(true);
    expect(isBuiltinGuidanceEntryId("gent_wf_code_change")).toBe(true);

    // 幂等性：再次启动不会递增版本号。
    const regBefore = repository.registryVersion();
    await service.initialize();
    expect(repository.registryVersion()).toBe(regBefore);
    expect(repository.findEntryById("gent_usage_narrative_report")!.version).toBe(1);

    // 用户编辑 manifest 分类的标题和说明后，再次启动绝不覆盖！
    await service.upsertCategory(ui, {
      categoryId: "gcat_workflow",
      expectedVersion: wfCat!.version,
      slug: "workflow",
      title: "我自定义的任务流程手册",
      description: "用户改写后的说明。",
      useWhen: wfCat!.useWhen,
      taskTypes: wfCat!.taskTypes,
      status: "active",
      priority: 105,
    }, trace);

    // 用户禁用一条内置条目（视为覆写），再次启动绝不重新启用或覆盖！
    const disabledBuiltin = await service.upsertEntry(ui, {
      entryId: "gent_usage_narrative_report",
      expectedVersion: narrative.version,
      categoryId: narrative.categoryId,
      slug: narrative.slug,
      title: narrative.title,
      summary: narrative.summary,
      content: "# 停用前定制版\n",
      taskTypes: narrative.taskTypes,
      stages: narrative.stages,
      artifactTypes: narrative.artifactTypes,
      triggers: narrative.triggers,
      prerequisites: narrative.prerequisites,
      acceptanceChecks: narrative.acceptanceChecks,
      status: "disabled",
      source: "manual",
    }, trace);
    expect(disabledBuiltin.status).toBe("disabled");
    expect(disabledBuiltin.source).toBe("builtin-override");
    expect(disabledBuiltin.overridden).toBe(true);

    // 更新磁盘上的种子文件。
    await fs.writeFile(
      path.join(seedDir, "usage", "narrative-reporting.md"),
      "# 自由叙事汇报指南 v2\n\n官方新版正文。\n",
      "utf8",
    );
    await fs.writeFile(
      path.join(seedDir, "workflows", "code-change.md"),
      "# 工程代码正式改动 v2\n\n官方自动更新。\n",
      "utf8",
    );

    await service.initialize();

    // 用户改过的分类仍保持用户标题。
    expect(repository.findCategoryById("gcat_workflow")!.title).toBe("我自定义的任务流程手册");
    // 未覆写的内置条目已自动同步到 v2。
    const syncedWf = repository.findEntryById("gent_wf_code_change")!;
    expect(syncedWf.version).toBe(2);
    expect(syncedWf.source).toBe("builtin");
    // 已覆写并停用的内置条目未被覆盖。
    const preservedDisabled = repository.findEntryById("gent_usage_narrative_report")!;
    expect(preservedDisabled.version).toBe(2);
    expect(preservedDisabled.status).toBe("disabled");
    expect(preservedDisabled.source).toBe("builtin-override");

    // 恢复默认后恢复为 active 与 v2 种子正文。
    const restored = await service.resetBuiltinEntry(ui, "gent_usage_narrative_report", trace);
    expect(restored.status).toBe("active");
    expect(restored.source).toBe("builtin");
    expect(restored.overridden).toBe(false);
    expect(restored.content).toContain("官方新版正文");

    database.close();
  });

  it("computes real-time guidance flow distinguishing philosophy contentRead vs bootstrap indexSeen and excluding admin", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "dashbear-guidance-flow-"));
    tempRoots.push(root);
    const seedDir = path.join(root, "seeds");
    await fs.mkdir(seedDir, { recursive: true });
    const philosophyPath = path.join(seedDir, "work-philosophy.md");
    await fs.writeFile(philosophyPath, "# 总纲\n", "utf8");
    await fs.writeFile(path.join(seedDir, "guide-a.md"), "# 指南 A\n", "utf8");
    await fs.writeFile(path.join(seedDir, "guide-b.md"), "# 指南 B\n", "utf8");
    await fs.writeFile(
      path.join(seedDir, "manifest.json"),
      JSON.stringify({
        schemaVersion: 1,
        categories: [
          {
            id: "gcat_dashbear_usage",
            slug: "dashbear_usage",
            title: "DashBear 使用与产出规范",
            description: "使用规范",
            useWhen: "始终",
            taskTypes: ["general"],
            priority: 110,
          },
          {
            id: "gcat_workflow",
            slug: "workflow",
            title: "任务流程 Playbook",
            description: "流程手册",
            useWhen: "执行任务时",
            taskTypes: ["workflow"],
            priority: 105,
          },
        ],
        entries: [
          {
            id: BUILTIN_PHILOSOPHY_ENTRY_ID,
            categoryId: "gcat_dashbear_usage",
            slug: "work-philosophy",
            title: "核心行动总纲",
            summary: "总纲",
            file: "work-philosophy.md",
          },
          {
            id: "gent_usage_a",
            categoryId: "gcat_dashbear_usage",
            slug: "guide-a",
            title: "指南 A",
            summary: "指南 A",
            file: "guide-a.md",
          },
          {
            id: "gent_wf_b",
            categoryId: "gcat_workflow",
            slug: "guide-b",
            title: "指南 B",
            summary: "指南 B",
            file: "guide-b.md",
          },
        ],
      }),
      "utf8",
    );

    const database = await KernelDatabase.open(path.join(root, "kernel.sqlite3"));
    database.initialize();
    const service = new GuidanceService(database, { philosophyPath });
    await service.initialize();

    // 管理台打开 admin 列表不应计入 AI 流经图。
    await service.query(ui, { category: "admin", entryIds: [] }, trace);
    const emptyFlow = await service.getGuidanceFlow(ui, {}, trace);
    expect(emptyFlow.summary.totalQueries).toBe(0);
    expect(emptyFlow.summary.bootstrapCalls).toBe(0);
    expect(emptyFlow.summary.contentReads).toBe(0);
    expect(emptyFlow.summary.uniqueEntriesRead).toBe(0);
    expect(emptyFlow.summary.totalActiveEntries).toBe(3);
    expect(emptyFlow.summary.coverageRatio).toBe(0);

    // 1) agentA 调用 bootstrap：gent_work_philosophy 计为 contentReadCount，其余计为 indexSeenCount。
    await service.query(agentA, { category: "bootstrap", entryIds: [] }, trace);
    // 2) agentA 按 entryId 实读 gent_wf_b。
    await service.query(agentA, { category: "bootstrap", entryId: "gent_wf_b", entryIds: [] }, trace);
    // 3) agentB 按分类读取 dashbear_usage（返回 philosophy + gent_usage_a 正文）。
    await service.query(agentB, { category: "dashbear_usage", entryIds: [] }, trace);

    const flow = await service.getGuidanceFlow(ui, { limit: 50 }, trace);
    expect(flow.summary).toEqual({
      totalQueries: 3,
      bootstrapCalls: 1,
      contentReads: 4, // bootstrap(philosophy=1) + entry(wf_b=1) + category(philosophy+usage_a=2)
      uniqueEntriesRead: 3,
      totalActiveEntries: 3,
      coverageRatio: 1,
    });
    expect(flow.callers).toHaveLength(2);
    expect(flow.nodeStats[BUILTIN_PHILOSOPHY_ENTRY_ID]).toMatchObject({
      entryId: BUILTIN_PHILOSOPHY_ENTRY_ID,
      contentReadCount: 2,
      indexSeenCount: 0,
      callers: ["agent-alpha", "agent-beta"],
      overridden: false,
    });
    expect(flow.nodeStats["gent_usage_a"]).toMatchObject({
      entryId: "gent_usage_a",
      contentReadCount: 1,
      indexSeenCount: 1,
      callers: ["agent-alpha", "agent-beta"],
    });
    expect(flow.nodeStats["gent_wf_b"]).toMatchObject({
      entryId: "gent_wf_b",
      contentReadCount: 1,
      indexSeenCount: 1,
      callers: ["agent-alpha"],
    });

    // 事件按时间倒序排列。
    expect(flow.events).toHaveLength(3);
    expect(flow.events[0]).toMatchObject({
      callerId: "agent-beta",
      mode: "category",
      category: "dashbear_usage",
    });
    expect(flow.events[1]).toMatchObject({
      callerId: "agent-alpha",
      mode: "entry",
      entryId: "gent_wf_b",
    });
    expect(flow.events[2]).toMatchObject({
      callerId: "agent-alpha",
      mode: "bootstrap",
      category: "bootstrap",
    });

    // 按 callerId 筛选：只看 agent-alpha 时，gent_usage_a 仅扫过目录、未实读正文！
    const alphaFlow = await service.getGuidanceFlow(ui, { callerId: "agent-alpha" }, trace);
    expect(alphaFlow.summary.totalQueries).toBe(2);
    expect(alphaFlow.summary.bootstrapCalls).toBe(1);
    expect(alphaFlow.summary.uniqueEntriesRead).toBe(2);
    expect(alphaFlow.summary.coverageRatio).toBeCloseTo(2 / 3, 4);
    expect(alphaFlow.nodeStats["gent_usage_a"]).toMatchObject({
      contentReadCount: 0,
      indexSeenCount: 1,
      lastReadAt: null,
    });
    expect(alphaFlow.nodeStats["gent_usage_a"]!.lastHitAt).not.toBeNull();

    // Agent 无权调用 getGuidanceFlow。
    await expect(service.getGuidanceFlow(agentA, {}, trace)).rejects.toMatchObject({
      code: "PERMISSION_DENIED",
    });

    database.close();
  });

  it("exposes /desktop/guidance/flow and /desktop/guidance/reset over HTTP for user-ui only while keeping MCP tool count at 15", async () => {
    kernel = await startTestKernel();
    const uiClient = await connectTestClient(kernel.running.endpoint, TOKEN_UI);
    const agentBClient = await connectTestClient(kernel.running.endpoint, TOKEN_B);
    try {
      // 外部 MCP 工具数保持 15 个不变。
      const mcpTools = await kernel.client.listTools();
      expect(mcpTools.tools).toHaveLength(15);
      expect(mcpTools.tools.some(t => t.name === "research_reset_guidance_entry")).toBe(false);
      expect(mcpTools.tools.some(t => t.name === "research_get_guidance_flow")).toBe(false);

      // Agent 调用 bootstrap 和一次目录查询。
      await kernel.client.invoke({
        name: "research_get_guidance",
        arguments: { category: "bootstrap", entryIds: [] },
      });
      await agentBClient.invoke({
        name: "research_get_guidance",
        arguments: { category: "bootstrap", entryId: BUILTIN_PHILOSOPHY_ENTRY_ID, entryIds: [] },
      });

      // Agent 调用 /desktop/guidance/flow 必须被拒绝。
      const forbiddenFlow = await kernel.client.invoke({
        name: "research_get_guidance_flow",
        arguments: {},
      });
      expect(forbiddenFlow.isError).toBe(true);

      // user-ui 调用 /desktop/guidance/flow 成功并返回完整契约（支持 sinceHours）。
      const flow = structuredContent<GuidanceFlowResult & { traceId: string }>(await uiClient.invoke({
        name: "research_get_guidance_flow",
        arguments: { limit: 80, sinceHours: 24 },
      }));
      expect(flow.generatedAt).toBeTruthy();
      expect(flow.summary.totalQueries).toBe(2);
      expect(flow.summary.bootstrapCalls).toBe(1);
      expect(flow.callers.map(c => c.callerId)).toEqual(expect.arrayContaining(["agent-a", "agent-b"]));
      expect(flow.nodeStats[BUILTIN_PHILOSOPHY_ENTRY_ID]?.contentReadCount).toBe(2);
      expect(flow.events).toHaveLength(2);
      expect(flow.events[0]?.returnedEntries[0]?.id).toBe(BUILTIN_PHILOSOPHY_ENTRY_ID);
    } finally {
      await agentBClient.close();
      await uiClient.close();
    }
  });

  it("supports end-to-end HTTP /desktop/guidance/entry (builtin override), /desktop/guidance/reset, and /desktop/guidance/flow with real manifest.json", async () => {
    kernel = await startTestKernel();
    const uiClient = await connectTestClient(kernel.running.endpoint, TOKEN_UI);
    const postDesktop = async (route: string, token: string, args: Record<string, unknown>) => {
      const response = await fetch(new URL(route, kernel!.running.endpoint), {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ command: "", arguments: args }),
      });
      return {
        status: response.status,
        body: await response.json() as { ok: boolean; data?: Record<string, unknown>; error?: { code: string } },
      };
    };

    try {
      // 1. 验证仓库真实的 config/guidance/manifest.json 已同步全部 11 条主干通用内置指导（文献 Playbook 已迁入插件，新增课题重大报告规范）。
      const initialBootstrap = structuredContent<{
        philosophy: string;
        entryIndex: Array<{ id: string; categoryId: string; builtin: boolean }>;
      }>(await kernel.client.invoke({
        name: "research_get_guidance",
        arguments: { category: "bootstrap", entryIds: [] },
      }));
      expect(initialBootstrap.entryIndex).toHaveLength(11);
      expect(initialBootstrap.entryIndex.some(e => e.id === BUILTIN_PHILOSOPHY_ENTRY_ID)).toBe(true);
      expect(initialBootstrap.entryIndex.some(e => e.id === "gent_usage_narrative_report")).toBe(true);
      expect(initialBootstrap.entryIndex.some(e => e.id === "gent_usage_major_report")).toBe(true);
      expect(initialBootstrap.entryIndex.some(e => e.id === "gent_wf_research_ideation")).toBe(true);
      expect(initialBootstrap.entryIndex.some(e => e.id === "gent_wf_code_change")).toBe(true);
      expect(initialBootstrap.entryIndex.some(e => e.id === "gent_wf_literature_survey")).toBe(false);
      expect(Buffer.byteLength(initialBootstrap.philosophy, "utf8")).toBeLessThanOrEqual(8192);
      const factoryPhilosophy = initialBootstrap.philosophy;

      // 2. Agent 调用全部管理台 HTTP 路由均返回 403 PERMISSION_DENIED。
      for (const route of [
        "/desktop/guidance/entry",
        "/desktop/guidance/reset",
        "/desktop/guidance/flow",
        "/desktop/guidance/instructions",
        "/desktop/guidance/l4-rules",
      ]) {
        const denied = await postDesktop(route, TOKEN_A, {});
        expect(denied.status).toBe(403);
        expect(denied.body.ok).toBe(false);
        expect(denied.body.error?.code).toBe("PERMISSION_DENIED");
      }

      // 3. 通过原始 HTTP POST /desktop/guidance/entry 覆写内置 gent_work_philosophy。
      const adminBefore = structuredContent<{
        categories: Array<{ entries: Array<{ id: string; categoryId: string; slug: string; title: string; summary: string; version: number; overridden?: boolean; builtinContent?: string }> }>;
      }>(await uiClient.invoke({
        name: "research_get_guidance",
        arguments: { category: "admin", entryIds: [] },
      }));
      const philoEntry = adminBefore.categories
        .flatMap(category => category.entries)
        .find(entry => entry.id === BUILTIN_PHILOSOPHY_ENTRY_ID);
      expect(philoEntry).toBeDefined();

      const overrideText = "# 用户定制版 DashBear 总纲\n\n本轮通过 HTTP /desktop/guidance/entry 覆写内置哲学。";
      const overrideRes = await postDesktop("/desktop/guidance/entry", TOKEN_UI, {
        entryId: BUILTIN_PHILOSOPHY_ENTRY_ID,
        expectedVersion: philoEntry!.version,
        categoryId: philoEntry!.categoryId,
        slug: philoEntry!.slug,
        title: philoEntry!.title,
        summary: philoEntry!.summary,
        content: overrideText,
        status: "active",
        source: "manual",
      });
      expect(overrideRes.status).toBe(200);
      expect(overrideRes.body.ok).toBe(true);
      expect(overrideRes.body.data?.entry).toMatchObject({
        id: BUILTIN_PHILOSOPHY_ENTRY_ID,
        builtin: true,
        overridden: true,
        source: "builtin-override",
      });

      // bootstrap.philosophy 必须立即返回用户覆写正文；admin 快照暴露 overridden=true 与出厂 builtinContent。
      const overriddenBootstrap = structuredContent<{ philosophy: string }>(await kernel.client.invoke({
        name: "research_get_guidance",
        arguments: { category: "bootstrap", entryIds: [] },
      }));
      expect(overriddenBootstrap.philosophy).toBe(overrideText);

      const adminOverridden = structuredContent<{
        categories: Array<{ entries: Array<{ id: string; overridden?: boolean; builtinContent?: string }> }>;
      }>(await uiClient.invoke({
        name: "research_get_guidance",
        arguments: { category: "admin", entryIds: [] },
      }));
      const overriddenView = adminOverridden.categories
        .flatMap(category => category.entries)
        .find(entry => entry.id === BUILTIN_PHILOSOPHY_ENTRY_ID);
      expect(overriddenView?.overridden).toBe(true);
      expect(overriddenView?.builtinContent).toBe(factoryPhilosophy);

      // 4. 通过原始 HTTP POST /desktop/guidance/reset 恢复内置出厂版。
      const resetRes = await postDesktop("/desktop/guidance/reset", TOKEN_UI, {
        entryId: BUILTIN_PHILOSOPHY_ENTRY_ID,
      });
      expect(resetRes.status).toBe(200);
      expect(resetRes.body.ok).toBe(true);
      expect(resetRes.body.data?.entry).toMatchObject({
        id: BUILTIN_PHILOSOPHY_ENTRY_ID,
        builtin: true,
        overridden: false,
        source: "builtin",
        content: factoryPhilosophy,
      });

      const restoredBootstrap = structuredContent<{ philosophy: string }>(await kernel.client.invoke({
        name: "research_get_guidance",
        arguments: { category: "bootstrap", entryIds: [] },
      }));
      expect(restoredBootstrap.philosophy).toBe(factoryPhilosophy);

      // 5. Agent 按 entryId 实读一条 Playbook，再用原始 HTTP POST /desktop/guidance/flow 核对流经统计。
      await kernel.client.invoke({
        name: "research_get_guidance",
        arguments: { category: "bootstrap", entryId: "gent_wf_code_change", entryIds: [] },
      });
      const flowRes = await postDesktop("/desktop/guidance/flow", TOKEN_UI, { limit: 80, sinceHours: 24 });
      expect(flowRes.status).toBe(200);
      expect(flowRes.body.ok).toBe(true);
      const flowData = flowRes.body.data as unknown as GuidanceFlowResult;
      expect(flowData.summary.bootstrapCalls).toBe(3);
      expect(flowData.summary.totalQueries).toBe(4);
      expect(flowData.nodeStats[BUILTIN_PHILOSOPHY_ENTRY_ID]?.contentReadCount).toBe(3);
      expect(flowData.nodeStats["gent_wf_code_change"]).toMatchObject({
        contentReadCount: 1,
        indexSeenCount: 3,
      });
      expect(flowData.nodeStats["gent_usage_narrative_report"]).toMatchObject({
        contentReadCount: 0,
        indexSeenCount: 3,
      });
    } finally {
      await uiClient.close();
    }
  });

  it("cleans legacy empty categories, renames gcat_general safely, retires builtin literature playbook, and prioritizes manual entries", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "dashbear-guidance-m029-"));
    tempRoots.push(root);
    const database = await KernelDatabase.open(path.join(root, "kernel.sqlite3"));
    database.initialize();
    const repository = new GuidanceRepository(database.connection);

    // 验证 migration 0029 已清理 7 个空占位分类并将系统默认 gcat_general 升级为「我的经验」。
    const catsAfterMigration = repository.listCategories(true);
    expect(catsAfterMigration.map(c => c.id)).toEqual(["gcat_general"]);
    expect(catsAfterMigration[0]).toMatchObject({
      id: "gcat_general",
      slug: "general",
      title: "我的经验",
    });

    // 验证在旧库中若存在非空 legacy 分类或用户编辑过的 gcat_general，0029 逻辑不会覆盖/误删。
    const nonEmptyRoot = await fs.mkdtemp(path.join(os.tmpdir(), "dashbear-guidance-m029-preserve-"));
    tempRoots.push(nonEmptyRoot);
    const db2 = await KernelDatabase.open(path.join(nonEmptyRoot, "kernel.sqlite3"));
    db2.initialize();
    const repo2 = new GuidanceRepository(db2.connection);
    // 手动模拟旧库状态：重新插入 gcat_paper_writing + 一条用户条目，并将 gcat_general 标记为用户编辑，再重跑 0029 SQL。
    const now = new Date().toISOString();
    repo2.insertCategory({
      id: "gcat_paper_writing",
      slug: "paper_writing",
      title: "论文写作",
      description: "legacy",
      useWhen: "legacy",
      taskTypes: [],
      status: "active",
      priority: 60,
      callerId: "system",
      callerKind: "user-ui",
      createdAt: now,
    });
    repo2.insertCategory({
      id: "gcat_review",
      slug: "review",
      title: "审阅",
      description: "empty legacy",
      useWhen: "empty",
      taskTypes: [],
      status: "active",
      priority: 30,
      callerId: "system",
      callerKind: "user-ui",
      createdAt: now,
    });
    repo2.insertEntry({
      id: "gent_user_paper_tip",
      categoryId: "gcat_paper_writing",
      slug: "my-paper-tip",
      title: "我的论文写作习惯",
      summary: "摘要",
      contentPath: "entries/gent_user_paper_tip/v1.md",
      taskTypes: [],
      stages: [],
      artifactTypes: [],
      triggers: [],
      prerequisites: [],
      acceptanceChecks: [],
      status: "active",
      source: "manual",
      callerId: "ui-admin",
      callerKind: "user-ui",
      createdAt: now,
    });
    db2.connection.prepare(
      "UPDATE guidance_categories SET title = '我的自定义总库', updated_by = 'ui-admin' WHERE id = 'gcat_general'",
    ).run();
    const sql0029 = await fs.readFile(
      path.resolve("src/storage/migrations/0029-clean-legacy-guidance-and-topic-flow.sql"),
      "utf8",
    );
    db2.connection.exec(sql0029);
    expect(repo2.findCategoryById("gcat_paper_writing")).toBeDefined();
    expect(repo2.findCategoryById("gcat_review")).toBeUndefined();
    expect(repo2.findCategoryById("gcat_general")?.title).toBe("我的自定义总库");
    db2.close();

    // 验证 initialize() 会清理未覆写的 gent_wf_literature_survey，但保留用户覆写版。
    const service = new GuidanceService(database);
    await service.initialize();
    repository.insertEntry({
      id: "gent_wf_literature_survey",
      categoryId: "gcat_workflow",
      slug: "literature-survey",
      title: "遗留文献 Playbook",
      summary: "应被清理",
      contentPath: "entries/gent_wf_literature_survey/v1.md",
      taskTypes: [],
      stages: [],
      artifactTypes: [],
      triggers: [],
      prerequisites: [],
      acceptanceChecks: [],
      status: "active",
      source: "builtin",
      callerId: "system",
      callerKind: "user-ui",
      createdAt: now,
    });
    await service.initialize();
    expect(repository.findEntryById("gent_wf_literature_survey")).toBeUndefined();

    // 若用户曾覆写为 builtin-override，initialize() 绝不删除。
    repository.insertEntry({
      id: "gent_wf_literature_survey",
      categoryId: "gcat_workflow",
      slug: "literature-survey",
      title: "用户覆写版文献 Playbook",
      summary: "应保留",
      contentPath: "entries/gent_wf_literature_survey/v2.md",
      taskTypes: [],
      stages: [],
      artifactTypes: [],
      triggers: [],
      prerequisites: [],
      acceptanceChecks: [],
      status: "active",
      source: "builtin-override",
      callerId: "ui-admin",
      callerKind: "user-ui",
      createdAt: now,
    });
    await service.initialize();
    expect(repository.findEntryById("gent_wf_literature_survey")?.source).toBe("builtin-override");

    // 验证 bootstrap.entryIndex 将用户自建条目紧排在 gent_work_philosophy 之后、次级内置条目前。
    const manual = await service.upsertEntry(ui, {
      categoryId: "gcat_general",
      slug: "my-writing-style",
      title: "我的写作偏好",
      summary: "结论先行，拒绝空话。",
      content: "# 我的写作偏好\n\n每段首句给结论。\n",
      taskTypes: ["general"],
      stages: [],
      artifactTypes: [],
      triggers: ["撰写报告"],
      prerequisites: [],
      acceptanceChecks: [],
      status: "active",
      source: "manual",
    }, trace);

    const bootstrap = await service.query(agentA, { category: "bootstrap", entryIds: [] }, trace);
    expect(bootstrap.entryIndex[0]?.id).toBe(BUILTIN_PHILOSOPHY_ENTRY_ID);
    expect(bootstrap.entryIndex[1]?.id).toBe(manual.id);
    expect(bootstrap.entryIndex[2]?.builtin).toBe(true);

    database.close();
  });

  it("supports editable L3 instructions (list/save/reset/persist) and DIY L4 custom rules (CRUD/matchL4Rules/persist)", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "dashbear-guidance-l3-l4-"));
    tempRoots.push(root);
    const database = await KernelDatabase.open(path.join(root, "kernel.sqlite3"));
    try {
      database.initialize();
      const service = new GuidanceService(database);
      await service.initialize();

      // --- L3 instructions ---
      const initialL3 = await service.manageInstructions(ui, { action: "list" }, trace);
      expect(initialL3.items).toHaveLength(8);
      expect(initialL3.items.some(item => item.id === "inst_stand_on_shoulders")).toBe(false);
      expect(initialL3.items.some(item => item.id === "inst_verify_prior_work")).toBe(false);
      expect(initialL3.items.some(item => item.id === "inst_clear_plain_reporting")).toBe(false);
      expect(initialL3.items.some(item => item.id === "inst_read_guidance_full")).toBe(false);
      expect(initialL3.items.some(item => item.id === "inst_run_scope_and_cleanliness")).toBe(false);
      expect(initialL3.items.every(item => item.builtin && item.enabled && !item.overridden)).toBe(true);
      expect(initialL3.activeInstructions).toHaveLength(8);

      const editedItems: InstructionRule[] = initialL3.items.map((item, idx) => {
        if (idx === 0) return { ...item, text: "【定制红线】绝对不要向用户粘贴内部提示全文。" };
        if (idx === 1) return { ...item, enabled: false };
        return item;
      });
      editedItems.push({
        id: "inst_user_chinese_only",
        text: "所有研究结论默认使用简体中文并附原始数据路径。",
        builtin: false,
        enabled: true,
      });

      const savedL3 = await service.manageInstructions(ui, {
        action: "save",
        items: editedItems,
      }, trace);
      expect(savedL3.items).toHaveLength(9);
      expect(savedL3.items[0]).toMatchObject({
        builtin: true,
        overridden: true,
        text: "【定制红线】绝对不要向用户粘贴内部提示全文。",
      });
      expect(savedL3.items[0]?.builtinText).toContain("不要向用户逐字倾倒");
      expect(savedL3.items[1]?.enabled).toBe(false);
      expect(savedL3.activeInstructions).toHaveLength(8); // 9 - 1 disabled
      expect(savedL3.activeInstructions).toContain("【定制红线】绝对不要向用户粘贴内部提示全文。");
      expect(savedL3.activeInstructions).toContain("所有研究结论默认使用简体中文并附原始数据路径。");

      // bootstrap.instructions 实时返回动态 L3 结果。
      const bootAfterL3 = await service.query(agentA, { category: "bootstrap", entryIds: [] }, trace);
      expect(bootAfterL3.instructions).toEqual(savedL3.activeInstructions);

      // --- L4 custom rules ---
      expect((await service.manageL4Rules(ui, { action: "list" }, trace)).rules).toEqual([]);
      const afterAdd1 = await service.manageL4Rules(ui, {
        action: "upsert",
        rule: {
          id: "l4_exp_seed",
          title: "实验必录随机种子",
          trigger: "create_run",
          runTypes: ["explore"],
          workflows: ["experiment-study"],
          hint: "实验开跑前先锁定随机种子并在 README 写明数据集版本。",
          recommendedEntryIds: ["gent_wf_experiment_study"],
          enabled: true,
        },
      }, trace);
      expect(afterAdd1.rules).toHaveLength(1);
      const createdAt1 = afterAdd1.rules[0]!.createdAt;

      const afterAdd2 = await service.manageL4Rules(ui, {
        action: "upsert",
        rule: {
          id: "l4_patch_check",
          title: "Patch 落地前跑单测",
          trigger: "apply_patch",
          runTypes: [],
          workflows: [],
          hint: "应用 patch 后立即运行受影响模块的单测。",
          recommendedEntryIds: ["gent_usage_patch_worktree"],
          enabled: true,
        },
      }, trace);
      expect(afterAdd2.rules).toHaveLength(2);

      // 更新已有规则保留 createdAt。
      const afterUpdate1 = await service.manageL4Rules(ui, {
        action: "upsert",
        rule: {
          id: "l4_exp_seed",
          title: "实验必录随机种子（更新）",
          trigger: "create_run",
          runTypes: ["explore"],
          workflows: ["experiment-study"],
          hint: "务必记录 seed 与硬件环境。",
          recommendedEntryIds: ["gent_wf_experiment_study"],
          enabled: true,
        },
      }, trace);
      expect(afterUpdate1.rules[0]?.createdAt).toBe(createdAt1);
      expect(afterUpdate1.rules[0]?.title).toBe("实验必录随机种子（更新）");

      // 验证 matchL4Rules 精准匹配。
      expect(service.matchL4Rules({
        trigger: "create_run",
        runType: "explore",
        workflow: "experiment-study",
      })).toEqual([{
        id: "l4_exp_seed",
        title: "实验必录随机种子（更新）",
        hint: "务必记录 seed 与硬件环境。",
        recommendedEntryIds: ["gent_wf_experiment_study"],
      }]);
      expect(service.matchL4Rules({
        trigger: "create_run",
        runType: "change",
        workflow: "experiment-study",
      })).toEqual([]);
      expect(service.matchL4Rules({
        trigger: "apply_patch",
      })).toHaveLength(1);

      // 重启新实例后 L3 与 L4 持久化完整恢复。
      const restarted = new GuidanceService(database);
      await restarted.initialize();
      expect((await restarted.manageInstructions(ui, { action: "list" }, trace)).activeInstructions)
        .toEqual(savedL3.activeInstructions);
      expect(restarted.matchL4Rules({ trigger: "apply_patch" })).toHaveLength(1);

      // 删除规则 + L3 一键恢复出厂默认。
      const afterDelete = await restarted.manageL4Rules(ui, {
        action: "delete",
        ruleId: "l4_exp_seed",
      }, trace);
      expect(afterDelete.rules.map(r => r.id)).toEqual(["l4_patch_check"]);

      const resetL3 = await restarted.manageInstructions(ui, { action: "reset" }, trace);
      expect(resetL3.items).toHaveLength(8);
      expect(resetL3.items.every(item => item.builtin && item.enabled && !item.overridden)).toBe(true);

      // Agent 无权管理 L3 / L4。
      await expect(restarted.manageInstructions(agentA, { action: "list" }, trace))
        .rejects.toMatchObject({ code: "PERMISSION_DENIED" });
      await expect(restarted.manageL4Rules(agentA, { action: "list" }, trace))
        .rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    } finally {
      database.close();
    }
  });

  it("isolates AI learning trace by topicId (explicit, recordCallerTopic fallback, and __global__) over HTTP", async () => {
    kernel = await startTestKernel();
    const uiClient = await connectTestClient(kernel.running.endpoint, TOKEN_UI);
    const agentBClient = await connectTestClient(kernel.running.endpoint, TOKEN_B);
    try {
      // MCP 工具总数依然严格保持 15 个（L3/L4 管理工具仅限桌面端路由）。
      const mcpTools = await kernel.client.listTools();
      expect(mcpTools.tools).toHaveLength(15);
      expect(mcpTools.tools.some(t => t.name === "research_manage_guidance_instructions")).toBe(false);
      expect(mcpTools.tools.some(t => t.name === "research_manage_l4_rules")).toBe(false);

      const topicA = structuredContent<{ topic: { id: string; title: string } }>(
        await kernel.client.invoke({
          name: "research_create_topic",
          arguments: {
            title: "课题 Alpha：强化学习对齐",
            goal: "研究 RLHF",
            workspaceRoot: kernel.workspaceA,
            preferences: {},
            idempotencyKey: "flow-topic-a",
          },
        }),
      ).topic;
      const topicB = structuredContent<{ topic: { id: string; title: string } }>(
        await kernel.client.invoke({
          name: "research_create_topic",
          arguments: {
            title: "课题 Beta：编译优化",
            goal: "研究编译器优化",
            workspaceRoot: kernel.workspaceB,
            preferences: {},
            idempotencyKey: "flow-topic-b",
          },
        }),
      ).topic;

      // 1) agent-a 显式带 topicA 调用 bootstrap，随后不带 topicId 读单条（应自动沿用 topicA）。
      await kernel.client.invoke({
        name: "research_get_guidance",
        arguments: { category: "bootstrap", topicId: topicA.id, entryIds: [] },
      });
      await kernel.client.invoke({
        name: "research_get_guidance",
        arguments: { category: "bootstrap", entryId: "gent_wf_code_change", entryIds: [] },
      });

      // 2) agent-b 未绑定课题前先调一次 bootstrap（归入 __global__）。
      await agentBClient.invoke({
        name: "research_get_guidance",
        arguments: { category: "bootstrap", entryIds: [] },
      });
      // 3) 通过 recordCallerTopic 记录 agent-b 进入 topicB，再调一次读条目（归入 topicB）。
      kernel.guidanceService.recordCallerTopic("agent-b", topicB.id);
      await agentBClient.invoke({
        name: "research_get_guidance",
        arguments: { category: "bootstrap", entryId: "gent_usage_quality_standards", entryIds: [] },
      });

      // 全部课题视图：共 4 次查询，topics 含 topicA、topicB 与 __global__ 且标题完整。
      const allFlow = structuredContent<GuidanceFlowResult>(await uiClient.invoke({
        name: "research_get_guidance_flow",
        arguments: { limit: 50 },
      }));
      expect(allFlow.summary.totalQueries).toBe(4);
      expect(allFlow.topics).toEqual(expect.arrayContaining([
        expect.objectContaining({ topicId: topicA.id, title: "课题 Alpha：强化学习对齐", queryCount: 2 }),
        expect.objectContaining({ topicId: topicB.id, title: "课题 Beta：编译优化", queryCount: 1 }),
        expect.objectContaining({ topicId: GLOBAL_GUIDANCE_FLOW_TOPIC_ID, title: "未绑定课题 / 全局", queryCount: 1 }),
      ]));

      // 仅看 topicA：严格隔离，只包含 agent-a 的 2 次查询与 gent_wf_code_change 实读。
      const flowA = structuredContent<GuidanceFlowResult>(await uiClient.invoke({
        name: "research_get_guidance_flow",
        arguments: { limit: 50, topicId: topicA.id },
      }));
      expect(flowA.summary.totalQueries).toBe(2);
      expect(flowA.events.every(e => e.topicId === topicA.id)).toBe(true);
      expect(flowA.nodeStats["gent_wf_code_change"]?.contentReadCount).toBe(1);
      expect(flowA.nodeStats["gent_usage_quality_standards"]?.contentReadCount).toBe(0);
      // 即使过滤了 topicA，flow.topics 仍保留全部课题列表以便切换下拉框展示计数。
      expect(flowA.topics).toHaveLength(3);

      // 仅看 __global__：只包含 agent-b 未绑定课题前的那 1 次 bootstrap。
      const flowGlobal = structuredContent<GuidanceFlowResult>(await uiClient.invoke({
        name: "research_get_guidance_flow",
        arguments: { limit: 50, topicId: GLOBAL_GUIDANCE_FLOW_TOPIC_ID },
      }));
      expect(flowGlobal.summary.totalQueries).toBe(1);
      expect(flowGlobal.events[0]?.topicId).toBeUndefined();
      expect(flowGlobal.events[0]?.callerId).toBe("agent-b");

      // 顺带验证桌面端 HTTP 调用 /desktop/guidance/instructions 与 /desktop/guidance/l4-rules。
      const l3Resp = structuredContent<{ items: InstructionRule[]; activeInstructions: string[] }>(
        await uiClient.invoke({
          name: "research_manage_guidance_instructions",
          arguments: { action: "list" },
        }),
      );
      expect(l3Resp.items).toHaveLength(8);

      const l4Resp = structuredContent<{ rules: CustomL4Rule[] }>(
        await uiClient.invoke({
          name: "research_manage_l4_rules",
          arguments: {
            action: "upsert",
            rule: {
              title: "新建变更任务必看质量标准",
              trigger: "create_run",
              runTypes: ["change"],
              workflows: [],
              hint: "交付前逐条核对质量标准。",
              recommendedEntryIds: ["gent_usage_quality_standards"],
              enabled: true,
            },
          },
        }),
      );
      expect(l4Resp.rules).toHaveLength(1);
      expect(kernel.guidanceService.matchL4Rules({ trigger: "create_run", runType: "change" })).toHaveLength(1);
    } finally {
      await agentBClient.close();
      await uiClient.close();
    }
  });
});
