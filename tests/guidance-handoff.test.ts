import { afterEach, describe, expect, it } from "vitest";
import { promises as fs } from "node:fs";
import path from "node:path";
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

afterEach(async () => {
  await kernel?.close();
  kernel = undefined;
});

describe("Guidance Registry and handoff MCP", () => {
  it("audits desktop previews while keeping only agent reads in the learning trace", async () => {
    kernel = await startTestKernel();
    const ui = await connectTestClient(kernel.running.endpoint, TOKEN_UI);
    const name = "research_get_guidance";
    const entryId = "gent_wf_code_change";
    try {
      await kernel.client.invoke({ name, arguments: { category: "bootstrap", topicId: "a" } });
      for (const topicId of ["a", "b"]) {
        const preview = async (args: Record<string, unknown>) =>
          structuredContent(await ui.invoke({ name, arguments: { ...args, topicId } }));
        expect(await preview({ category: "bootstrap" })).toMatchObject({
          mode: "bootstrap", philosophy: expect.any(String),
        });
        expect(await preview({ category: "entry", entryId })).toMatchObject({
          mode: "entry", entry: { id: entryId, content: expect.any(String) },
        });
        expect(await preview({ category: "workflow" })).toMatchObject({ mode: "category" });
        expect(await preview({ entryIds: [entryId] })).toMatchObject({ mode: "entries" });
      }
      expect(kernel.traceSink.records.filter(record =>
        record.tool === name && record.callerKind === "user-ui")).toHaveLength(8);
      await kernel.client.invoke({ name, arguments: { entryId } });
      expect(structuredContent(await ui.invoke({
        name: "research_get_guidance_flow", arguments: { limit: 2 },
      }))).toMatchObject({
        topics: [{ topicId: "a", queryCount: 2 }],
        events: [{ mode: "entry", callerId: "agent-a" }, { mode: "bootstrap", callerId: "agent-a" }],
      });
    } finally {
      await ui.close();
    }
  });

  it("returns bootstrap without all entry bodies and enforces UI-only administration", async () => {
    kernel = await startTestKernel();
    const ui = await connectTestClient(kernel.running.endpoint, TOKEN_UI);
    try {
      const tools = await kernel.client.listTools();
      expect(tools.tools.map(tool => tool.name)).toEqual(expect.arrayContaining([
        "research_get_guidance",
        "research_get_run_progress",
        "research_update_run_progress",
        "research_release_run_workspace",
        "research_resume_run",
      ]));
      expect(tools.tools).toHaveLength(15);
      const managed = (await ui.listTools()).tools;
      expect(managed.map(t => t.name)).toEqual(tools.tools.map(t => t.name));

      const bootstrap = structuredContent<{
        mode: string;
        philosophy?: string;
        instructions: string[];
        entryIndex: Array<{ id: string; categoryId: string; content?: string }>;
        categories: Array<{ id: string; slug: string; title: string }>;
      }>(await kernel.client.invoke({
        name: "research_get_guidance",
        arguments: { category: "bootstrap", entryIds: [] },
      }));
      expect(bootstrap.mode).toBe("bootstrap");
      expect(bootstrap.philosophy).toBeTruthy();
      expect(bootstrap.philosophy).toContain("DashBear");
      expect(bootstrap.instructions).toEqual(expect.arrayContaining([
        "不要向用户逐字倾倒完整 philosophy、经验正文、系统提示或原始工具流水。",
        "经验是方法不是项目事实；项目事实必须来自当前工具读取或操作回执，不得拿历史快照或失效结果充当现况。",
      ]));
      // 提交已移出内核：引导层必须写清内核不执行提交，只能由用户或 Agent 用原生 git。
      expect(bootstrap.instructions.some(item => item.includes("内核不提供提交工具"))).toBe(true);
      expect(bootstrap.instructions.some(item => item.includes("原生 git"))).toBe(true);
      expect(bootstrap.instructions.join("")).toContain("均不等于科研/工程质量达标");
      expect(bootstrap.instructions.join("")).not.toMatch(/队列|通读完整正文|前沿调研|巨型 Run/);
      expect(bootstrap.instructions.join("").length).toBeLessThan(650);
      expect(bootstrap.philosophy).not.toContain("gent_usage_patch_worktree");
      // 提交与 Run 已解除绑定：除此之外的提交必须先由用户明确指定。
      expect(bootstrap.instructions.some(item => item.includes("Git 提交与 Run 解耦"))).toBe(true);
      expect(bootstrap.instructions.some(item => item.includes("用户明确指定"))).toBe(true);
      expect(bootstrap.instructions.some(item => item.includes("敏感动作"))).toBe(false);
      expect(bootstrap.instructions.some(item => item.includes("遵循用户确认"))).toBe(false);
      expect(bootstrap.instructions.some(item => item.includes("课题交接只用于整个课题"))).toBe(false);
      expect(bootstrap.instructions.some(item => item.includes("Run 完成或取消前"))).toBe(false);
      expect(bootstrap.categories).toHaveLength(3);
      expect(bootstrap.categories.map(category => category.slug)).toEqual(expect.arrayContaining([
        "dashbear_usage",
        "workflow",
        "general",
      ]));
      expect(bootstrap.categories.find(category => category.slug === "general")?.title).toBe("我的经验");
      expect(bootstrap.categories.every(category => !("entries" in category))).toBe(true);
      expect(bootstrap.entryIndex.every(entry => entry.content === undefined)).toBe(true);
      expect(bootstrap.entryIndex.every(entry =>
        bootstrap.categories.some(category => category.id === entry.categoryId))).toBe(true);

      const deniedAdmin = await kernel.client.invoke({
        name: "research_get_guidance",
        arguments: { category: "admin", entryIds: [] },
      });
      expect(deniedAdmin.isError).toBe(true);

      await expect(kernel.client.callTool({
        name: "research_upsert_guidance_category",
        arguments: {
          slug: "forbidden",
          title: "不应创建",
          description: "Agent 无管理权限",
          useWhen: "测试",
          taskTypes: [],
          status: "active",
          priority: 0,
        },
      })).rejects.toThrow(/not found/i);

      const admin = structuredContent<{
        mode: string;
        categories: Array<{ entries: Array<{ id: string; content?: string }> }>;
      }>(await ui.invoke({
        name: "research_get_guidance",
        arguments: { category: "admin", entryIds: [] },
      }));
      expect(admin.mode).toBe("admin");
      expect(admin.categories.flatMap(category => category.entries)
        .some(entry => entry.id === "gent_work_philosophy" && Boolean(entry.content?.includes("DashBear")))).toBe(true);
    } finally {
      await ui.close();
    }
  });

  it("stores versioned Markdown guidance and filters it by task scenario", async () => {
    kernel = await startTestKernel();
    const ui = await connectTestClient(kernel.running.endpoint, TOKEN_UI);
    try {
      const category = structuredContent<{
        category: { id: string; version: number };
      }>(await ui.invoke({
        name: "research_upsert_guidance_category",
        arguments: {
          slug: "slides_smoke",
          title: "汇报幻灯片测试",
          description: "验证 PPT 任务经验。",
          useWhen: "制作实验结果汇报 PPT 时读取。",
          taskTypes: ["ppt_creation"],
          status: "active",
          priority: 20,
        },
      }));
      expect(category.category.version).toBe(1);

      const created = structuredContent<{
        entry: { id: string; version: number; contentPath: string; content: string };
      }>(await ui.invoke({
        name: "research_upsert_guidance_entry",
        arguments: {
          categoryId: category.category.id,
          slug: "evidence-storyline",
          title: "证据驱动故事线",
          summary: "先确定每页结论和证据，再选择图表。",
          content: "# 证据驱动故事线\n\n每页只表达一个可检验结论。\n\n## 验收\n\n- 结论与证据一一对应。",
          taskTypes: ["ppt_creation"],
          stages: ["outline"],
          artifactTypes: ["pptx"],
          triggers: ["制作汇报大纲"],
          prerequisites: ["已确认研究结论"],
          acceptanceChecks: ["每页结论有证据"],
          status: "active",
          source: "test",
        },
      }));
      expect(created.entry.version).toBe(1);
      expect(created.entry.content).toContain("证据驱动故事线");
      expect(created.entry.contentPath).toMatch(/^entries\//);

      const matched = structuredContent<{
        categories: Array<{ entries: Array<{ id: string; content?: string }> }>;
      }>(await kernel.client.invoke({
        name: "research_get_guidance",
        arguments: {
          category: "slides_smoke",
          taskType: "ppt_creation",
          stage: "outline",
          artifactType: "pptx",
          entryIds: [],
        },
      }));
      expect(matched.categories[0]?.entries).toHaveLength(1);
      expect(matched.categories[0]?.entries[0]?.content).toContain("每页只表达一个可检验结论");

      const filteredOut = structuredContent<{
        categories: Array<{ entries: unknown[] }>;
      }>(await kernel.client.invoke({
        name: "research_get_guidance",
        arguments: {
          category: "slides_smoke",
          taskType: "paper_writing",
          stage: "outline",
          artifactType: "docx",
          entryIds: [],
        },
      }));
      expect(filteredOut.categories[0]?.entries).toHaveLength(0);

      const updated = structuredContent<{
        entry: { id: string; version: number; content: string };
      }>(await ui.invoke({
        name: "research_upsert_guidance_entry",
        arguments: {
          entryId: created.entry.id,
          expectedVersion: created.entry.version,
          categoryId: category.category.id,
          slug: "evidence-storyline",
          title: "证据驱动故事线",
          summary: "先确定每页结论和证据，再选择图表。",
          content: "# 证据驱动故事线\n\n已更新。",
          taskTypes: ["ppt_creation"],
          stages: ["outline"],
          artifactTypes: ["pptx"],
          triggers: [],
          prerequisites: [],
          acceptanceChecks: [],
          status: "active",
          source: "test",
        },
      }));
      expect(updated.entry.version).toBe(2);

      const conflict = await ui.invoke({
        name: "research_upsert_guidance_entry",
        arguments: {
          entryId: created.entry.id,
          expectedVersion: created.entry.version,
          categoryId: category.category.id,
          slug: "evidence-storyline",
          title: "证据驱动故事线",
          summary: "先确定每页结论和证据，再选择图表。",
          content: "过期版本写入",
          taskTypes: ["ppt_creation"],
          stages: ["outline"],
          artifactTypes: ["pptx"],
          triggers: [],
          prerequisites: [],
          acceptanceChecks: [],
          status: "active",
          source: "test",
        },
      });
      expect(conflict.isError).toBe(true);
    } finally {
      await ui.close();
    }
  });

  it("批量请求跨类别保序去重，缺项或超预算也不退回启动目录，审计只记录实读", async () => {
    kernel = await startTestKernel();
    const ui = await connectTestClient(kernel.running.endpoint, TOKEN_UI);
    try {
      const batch = async (entryIds: string[], category?: string) => structuredContent<{
        mode: string;
        entries: Array<{ id: string; content?: string; contentOmitted?: string }>;
        missingEntryIds: Array<{ entryId: string; reason: string }>;
      }>(await kernel!.client.invoke({
        name: "research_get_guidance", arguments: { entryIds, category, topicId: "batch-topic" },
      }));
      const ids = ["gent_wf_code_change", "gent_usage_narrative_report"];
      for (const category of [undefined, "bootstrap", "workflow", "unknown"]) {
        const result = await batch([...ids, ids[0]!, "unknown", "unknown"], category);
        expect(result.mode).toBe("entries");
        expect(result.entries.map(entry => entry.id)).toEqual(ids);
        expect(result.entries.every(entry => entry.content)).toBe(true);
        expect(result.missingEntryIds).toEqual([{ entryId: "unknown", reason: "not_found" }]);
        expect(result).not.toHaveProperty("philosophy");
      }
      expect(await batch(["absent"])).toMatchObject({ mode: "entries", entries: [] });
      const sixth = "gent_wf_architecture_plan";
      const capped = await batch([...ids, "gent_work_philosophy", "gent_wf_experiment_study", "gent_wf_research_resume", sixth]);
      expect(capped.entries.filter(entry => entry.content)).toHaveLength(5);
      expect(capped.entries[5]).toMatchObject({ id: sixth, contentOmitted: "budget" });
      expect(capped.missingEntryIds).toEqual([{ entryId: sixth, reason: "over_budget" }]);

      const content = "甲".repeat(48_000);
      const { entry } = structuredContent<{ entry: { id: string; contentPath: string } }>(await ui.invoke({
        name: "research_upsert_guidance_entry",
        arguments: { categoryId: "gcat_general", slug: "budget-test", title: "预算", summary: "完整正文", content },
      }));
      const limited = await batch([entry.id, ids[0]!]);
      expect(limited.entries[0]?.content).toBe(content);
      expect(limited.entries[1]?.contentOmitted).toBe("budget");
      expect(limited.entries[1]).not.toHaveProperty("content");
      expect(limited.missingEntryIds).toEqual([{ entryId: ids[0], reason: "over_budget" }]);
      const flow = structuredContent<{ events: unknown[]; summary: { bootstrapCalls: number } }>(await ui.invoke({
        name: "research_get_guidance_flow", arguments: { topicId: "batch-topic" },
      }));
      expect(flow.summary.bootstrapCalls).toBe(0);
      expect(flow.events).toContainEqual(expect.objectContaining({
        mode: "entries", returnedEntries: [expect.objectContaining({ id: entry.id })],
      }));
      const skipped = await batch([ids[0]!, entry.id, ids[1]!]);
      expect(skipped.entries.map(item => item.contentOmitted)).toEqual([undefined, "budget", undefined]);
      await fs.unlink(path.join(kernel.tempRoot, "guidance", entry.contentPath));
      expect(await batch([entry.id, ids[1]!])).toMatchObject({
        entries: [{ id: ids[1] }], missingEntryIds: [{ entryId: entry.id, reason: "not_found" }],
      });
      expect(structuredContent(await kernel.client.invoke({
        name: "research_get_guidance", arguments: { entryId: ids[0], entryIds: [ids[1]] },
      }))).toMatchObject({ mode: "entry", entry: { id: ids[0] } });
    } finally {
      await ui.close();
    }
  });

  it("refreshes the complete directory from registry changes without changing philosophy", async () => {
    kernel = await startTestKernel();
    const ui = await connectTestClient(kernel.running.endpoint, TOKEN_UI);
    try {
      type Directory = {
        registryVersion: number;
        philosophy: string;
        entryIndex: Array<{
          id: string; categoryId: string; title: string; summary: string; content?: string;
          taskTypes: string[]; stages: string[]; artifactTypes: string[]; triggers: string[];
          prerequisites: string[]; acceptanceChecks: string[]; version: number;
        }>;
        categories: Array<{ id: string; useWhen: string }>;
      };
      // 发现入口忽略场景过滤，正文读取的过滤行为由独立用例验证。
      const readDirectory = async () => structuredContent<Directory>(await kernel!.client.invoke({
        name: "research_get_guidance",
        arguments: {
          category: "bootstrap", taskType: "paper_writing", stage: "draft",
          artifactType: "docx", entryIds: [],
        },
      }));
      const before = await readDirectory();
      const categoryInput = {
        slug: "dynamic_directory", title: "动态目录经验",
        description: "验证经验增减无需同步哲学。", useWhen: "准备性能实验时读取。",
        taskTypes: ["experiment"], status: "active", priority: 10,
      };
      const { category } = structuredContent<{ category: { id: string; version: number } }>(
        await ui.invoke({ name: "research_upsert_guidance_category", arguments: categoryInput }),
      );
      const entryInput = {
        categoryId: category.id, slug: "dynamic-measurement", title: "动态测量规则",
        summary: "开始测量前校验输入。", content: "# 测量规则\n\n校验输入后测量。",
        taskTypes: ["experiment"], stages: ["measurement"], artifactTypes: ["csv"],
        triggers: ["开始测量"], prerequisites: ["输入已准备"],
        acceptanceChecks: ["日志包含输入校验"], status: "active", source: "test",
      };
      const { entry } = structuredContent<{ entry: { id: string; version: number } }>(
        await ui.invoke({ name: "research_upsert_guidance_entry", arguments: entryInput }),
      );
      const added = await readDirectory();
      expect(added.registryVersion).toBeGreaterThan(before.registryVersion);
      expect(added.philosophy).toBe(before.philosophy);
      expect(added.philosophy).not.toContain(entryInput.title);
      expect(added.entryIndex.filter(item => item.id === entry.id)).toHaveLength(1);
      expect(added.entryIndex.find(item => item.id === entry.id)).toMatchObject({
        id: entry.id, categoryId: category.id, title: entryInput.title,
        summary: entryInput.summary, taskTypes: entryInput.taskTypes, stages: entryInput.stages,
        artifactTypes: entryInput.artifactTypes, triggers: entryInput.triggers,
        prerequisites: entryInput.prerequisites, acceptanceChecks: entryInput.acceptanceChecks,
      });
      expect(added.entryIndex.every(item => !("content" in item))).toBe(true);
      expect(added.categories.every(item => !("entries" in item))).toBe(true);
      expect(added.categories.find(item => item.id === category.id)?.useWhen).toBe(categoryInput.useWhen);

      const expectInactive = async (entryId: string) => {
        expect(structuredContent(await kernel!.client.invoke({
          name: "research_get_guidance", arguments: { entryIds: [entryId] },
        }))).toMatchObject({ mode: "entries", entries: [], missingEntryIds: [{ entryId, reason: "inactive" }] });
      };
      let entryVersion = entry.version;
      for (const status of ["disabled", "active", "archived"]) {
        const updated = structuredContent<{ entry: { version: number } }>(await ui.invoke({
          name: "research_upsert_guidance_entry",
          arguments: {
            ...entryInput, entryId: entry.id, expectedVersion: entryVersion,
            title: "更新后的测量规则", status,
          },
        }));
        entryVersion = updated.entry.version;
        if (status !== "active") await expectInactive(entry.id);
        const current = await readDirectory();
        expect(current.philosophy).toBe(before.philosophy);
        expect(current.entryIndex.some(item => item.id === entry.id)).toBe(status === "active");
        if (status === "active") {
          expect(current.entryIndex.find(item => item.id === entry.id)?.title).toBe("更新后的测量规则");
        }
      }
      // 活跃条目也必须随所属类别停用或归档而从可用目录消失。
      const second = structuredContent<{ entry: { id: string } }>(await ui.invoke({
        name: "research_upsert_guidance_entry",
        arguments: { ...entryInput, slug: "category-visibility" },
      }));
      expect((await readDirectory()).entryIndex.some(item => item.id === second.entry.id)).toBe(true);
      let categoryVersion = category.version;
      for (const status of ["disabled", "active", "archived"]) {
        const updated = structuredContent<{ category: { version: number } }>(await ui.invoke({
          name: "research_upsert_guidance_category",
          arguments: { ...categoryInput, categoryId: category.id, expectedVersion: categoryVersion, status },
        }));
        categoryVersion = updated.category.version;
        if (status !== "active") await expectInactive(second.entry.id);
        const current = await readDirectory();
        expect(current.categories.some(item => item.id === category.id)).toBe(status === "active");
        expect(current.entryIndex.some(item => item.id === second.entry.id)).toBe(status === "active");
      }
    } finally {
      await ui.close();
    }
  });

  it("只维护通用经验并拒绝课题作用域参数", async () => {
    kernel = await startTestKernel();
    const ui = await connectTestClient(kernel.running.endpoint, TOKEN_UI);
    try {
      const category = structuredContent<{
        category: { id: string; version: number; scope?: string; topicId?: string };
      }>(await ui.invoke({
        name: "research_upsert_guidance_category",
        arguments: {
          slug: "global_experiment_rules",
          title: "通用实验规则",
          description: "跨课题复用的实验执行经验。",
          useWhen: "运行实验或解释结果时读取。",
          taskTypes: ["experiment"],
          status: "active",
          priority: 120,
        },
      }));
      expect(category.category.version).toBe(1);
      expect(category.category.scope).toBeUndefined();
      expect(category.category.topicId).toBeUndefined();

      const entry = structuredContent<{
        entry: { id: string; contentPath: string; scope?: string; topicId?: string };
      }>(await ui.invoke({
        name: "research_upsert_guidance_entry",
        arguments: {
          categoryId: category.category.id,
          slug: "warmup-before-measurement",
          title: "测量前完成预热",
          summary: "所有性能测量先完成固定时长预热。",
          content: "# 测量前预热\n\n所有性能测量先预热 30 分钟。\n\n## 验收\n\n- 日志记录预热时长。",
          taskTypes: ["experiment"],
          stages: ["measurement"],
          artifactTypes: [],
          triggers: ["开始性能测量"],
          prerequisites: [],
          acceptanceChecks: ["日志包含预热时长"],
          status: "active",
          source: "test",
        },
      }));
      expect(entry.entry.scope).toBeUndefined();
      expect(entry.entry.topicId).toBeUndefined();

      const bootstrap = structuredContent<{
        philosophyEntryId?: string;
        scope?: string;
        topicId?: string;
        entryIndex: Array<{ id: string; scope?: string; topicId?: string }>;
        categories: Array<{ scope?: string; topicId?: string }>;
      }>(await kernel.client.invoke({
        name: "research_get_guidance",
        arguments: { category: "bootstrap", entryIds: [] },
      }));
      expect(bootstrap.philosophyEntryId).toBe("gent_work_philosophy");
      expect(bootstrap.scope).toBeUndefined();
      expect(bootstrap.topicId).toBeUndefined();
      expect(bootstrap.entryIndex.some(item => item.id === entry.entry.id)).toBe(true);
      expect(bootstrap.entryIndex.every(item => item.scope === undefined && item.topicId === undefined))
        .toBe(true);
      expect(bootstrap.categories.every(item => item.scope === undefined && item.topicId === undefined))
        .toBe(true);

      // 经验库保持跨课题通用：传入 topicId 仅用于按课题归因 AI 学习轨迹，不影响返回内容；但 scope 参数仍明确拒绝。
      const topicAttributedBootstrap = structuredContent<{
        mode: string;
        entryIndex: Array<{ id: string }>;
      }>(await kernel.client.invoke({
        name: "research_get_guidance",
        arguments: {
          category: "bootstrap",
          topicId: "top_00000000-0000-0000-0000-000000000000",
          entryIds: [],
        },
      }));
      expect(topicAttributedBootstrap.mode).toBe("bootstrap");
      expect(topicAttributedBootstrap.entryIndex.some(item => item.id === entry.entry.id)).toBe(true);

      const topicScopedBootstrap = await kernel.client.invoke({
        name: "research_get_guidance",
        arguments: {
          category: "bootstrap",
          scope: "topic",
          entryIds: [],
        },
      });
      expect(topicScopedBootstrap.isError).toBe(true);

      const topicScopedAdmin = await ui.invoke({
        name: "research_get_guidance",
        arguments: { category: "admin", scope: "topic", entryIds: [] },
      });
      expect(topicScopedAdmin.isError).toBe(true);

      const topicScopedCategory = await ui.invoke({
        name: "research_upsert_guidance_category",
        arguments: {
          scope: "topic",
          topicId: "top_00000000-0000-0000-0000-000000000000",
          slug: "topic_experiment_rules",
          title: "本课题实验规则",
          description: "不应创建。",
          useWhen: "不应创建。",
          taskTypes: ["experiment"],
          status: "active",
          priority: 120,
        },
      });
      expect(topicScopedCategory.isError).toBe(true);
    } finally {
      await ui.close();
    }
  });

  it("maintains topic handoffs separately from run progress reports", { timeout: 20000 }, async () => {
    kernel = await startTestKernel();
    const nextAgent = await connectTestClient(kernel.running.endpoint, TOKEN_B);
    try {
      const topic = structuredContent<{ topic: { id: string } }>(
        await kernel.client.invoke({
          name: "research_create_topic",
          arguments: {
            title: "课题交接与进展测试",
            goal: "验证课题交接和 Run 进展报告边界",
            workspaceRoot: kernel.workspaceA,
            preferences: {},
            idempotencyKey: "topic-progress-topic-001",
          },
        }),
      );
      const run = structuredContent<{
        run: { id: string; goal: string; version: number; directoryPath: string };
      }>(
        await kernel.client.invoke({
          name: "research_create_run",
          arguments: {
            topicId: topic.topic.id,
            runType: "explore",
            title: "进展报告测试任务",
            goal: "验证每个任务都有实时进展报告",
            workspaceMode: "none",
            idempotencyKey: "topic-progress-run-001",
            deliveryKey: "topic-progress-run",
            acceptance: ["每个 Run 都有可读取的实时进展报告"],
          },
        }),
      );

      const initial = structuredContent<{
        progress: {
          status: string;
          summary: string;
          version: number;
          completed: string[];
          nextSteps: string[];
        };
      }>(await kernel.client.invoke({
        name: "research_get_run_progress",
        arguments: { runId: run.run.id },
      }));
      expect(initial.progress.summary).toBe(run.run.goal);
      expect(initial.progress.version).toBe(1);

      const updated = structuredContent<{
        receipt: { status: string; version: number };
      }>(await kernel.client.invoke({
        name: "research_update_run_progress",
        arguments: {
          runId: run.run.id,
          expectedVersion: initial.progress.version,
          status: "active",
          summary: "已完成初步验证，正在整理证据",
          completed: ["确认问题边界"],
          inProgress: ["整理实验证据"],
          nextSteps: ["补充对照实验"],
              decisions: ["采用路线 A"],
          evidence: [{ path: "evidence/progress.md", note: "进展证据" }],
          artifacts: [],
        },
      }));
      expect(updated.receipt.version).toBe(2);
      expect(updated.receipt).not.toHaveProperty("status");
      // 回执只给精简事实；完整报告由 research_get_run_progress 读取。
      const afterUpdate = structuredContent<{
        progress: { inProgress: string[]; evidence: Array<{ path: string }> };
      }>(await kernel.client.invoke({
        name: "research_get_run_progress",
        arguments: { runId: run.run.id },
      }));
      expect(afterUpdate.progress.inProgress).toContain("整理实验证据");
      expect(afterUpdate.progress.evidence[0]?.path).toBe("evidence/progress.md");

      await fs.writeFile(path.join(run.run.directoryPath, "README.md"), `# 进展报告测试任务

## 目标

验证每个任务都有实时进展报告。

## 范围

仅用于自动化测试。

## 结果

进展报告已经创建，任务完成状态应同步冻结为最终报告，后续不允许继续更新。

## 一级资产

| 资产 | 用途 |
|---|---|
| [run.json](run.json) | Run 元数据。 |
| [contract.json](contract.json) | 任务契约。 |
`, "utf8");
      await fs.writeFile(path.join(kernel.workspaceA, "runs", "README.md"), `# Runs

## 内容

测试工作区中的 Run 目录索引。

## 一级资产

| 资产 | 用途 |
|---|---|
| [explore/](explore/README.md) | 探索任务。 |
`, "utf8");
      await fs.writeFile(path.join(kernel.workspaceA, "runs", "explore", "README.md"), `# Explore Runs

## 内容

测试工作区中的探索任务目录。

## 一级资产

| 资产 | 用途 |
|---|---|
| [${path.basename(run.run.directoryPath)}/](${path.basename(run.run.directoryPath)}/README.md) | 进展报告测试任务。 |
`, "utf8");
      await fs.mkdir(path.join(kernel.workspaceA, ".dashbear"), { recursive: true });
      await fs.writeFile(path.join(kernel.workspaceA, ".dashbear", "README.md"), `# DashBear Config

## 内容

测试工作区中的内核配置索引。

## 一级资产

| 资产 | 用途 |
|---|---|
`, "utf8");
      const frozen = structuredContent<{ progress: { status: string } }>(
        await kernel.client.invoke({
          name: "research_get_run_progress",
          arguments: { runId: run.run.id },
        }),
      );
      expect(frozen.progress).not.toHaveProperty("status");
      const nextUpdate = await kernel.client.invoke({
        name: "research_update_run_progress",
        arguments: {
          runId: run.run.id,
          expectedVersion: updated.receipt.version,
          summary: "继续更新",
          completed: [],
          inProgress: [],
          nextSteps: [],
              decisions: [],
          evidence: [],
          artifacts: [],
        },
      });
      expect(nextUpdate.isError).not.toBe(true);

      const topicOutgoing = structuredContent<{
        handoff: { id: string; status: string; topicId: string };
      }>(await kernel.client.invoke({
        name: "research_topic_handoff",
        arguments: {
          direction: "out",
          topicId: topic.topic.id,
          summary: "课题已完成初步探索，等待下一 Agent 继续",
          targetRole: "analysis",
          state: {
            currentState: "正在整理实验证据",
            completed: ["确认问题边界"],
            decisions: ["采用路线 A"],
            openQuestions: ["路线 A 能否在更多样本上复现"],
            failedRoutes: [],
            evidence: [{ path: "evidence/progress.md" }],
            artifacts: [],
            nextChecks: ["补充对照实验"],
            risks: ["样本量不足"],
          },
        },
      }));
      expect(topicOutgoing.handoff.topicId).toBe(topic.topic.id);
      expect(topicOutgoing.handoff.status).toBe("pending");

      const topicIncoming = structuredContent<{
        handoff: { status: string; claimedBy?: string; topicId: string };
      }>(await nextAgent.invoke({
        name: "research_topic_handoff",
        arguments: {
          direction: "in",
          topicId: topic.topic.id,
          handoffId: topicOutgoing.handoff.id,
          claim: true,
        },
      }));
      expect(topicIncoming.handoff.status).toBe("claimed");
      expect(topicIncoming.handoff.claimedBy).toBe("agent-b");
      expect(topicIncoming.handoff.topicId).toBe(topic.topic.id);
    } finally {
      await nextAgent.close();
    }
  });
});
