import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildGuidanceNextRead,
  resolveRecommendedGuidanceIds,
  type CustomL4Hint,
  type GuidanceNextRead,
  type L4RuleMatcher,
} from "../src/application/workflow-guidance.js";
import { present } from "../src/protocol/presentation.js";
import { registerRunTools } from "../src/tools/run-tools.js";
import type { CallToolResult } from "@modelcontextprotocol/server";
import type { CoreRegistry } from "../src/protocol/core-registry.js";
import { connectTestClient, startTestKernel, structuredContent, TOKEN_A, type TestKernel } from "./helpers.js";

interface WorkflowGuidance {
  recommendedGuidanceIds: string[];
  customHints?: CustomL4Hint[];
  runTypeChoice: { hint: string; daily: string };
  patchFirst: { hint: string; exceptions: string[] };
  lightPatch: {
    hint: string;
    createPatch: { tool: string; arguments: Record<string, unknown> };
  };
  dailyReport: string;
}

interface ReportingGuidance {
  narrativeFocus: string;
  recommendedGuidanceIds: string[];
  nextRead?: GuidanceNextRead[];
  hint: string;
}

let kernel: TestKernel | undefined;

afterEach(async () => {
  await kernel?.close();
  kernel = undefined;
});

describe("第四层改动引导与 Playbook 推荐", () => {
  it("创建与拉起 Run 时都返回改动分类、Playbook 推荐与正式化建议", async () => {
    kernel = await startTestKernel();
    const topic = structuredContent<{ topic: { id: string } }>(await kernel.client.invoke({
      name: "research_create_topic",
      arguments: {
        title: "改动引导课题",
        goal: "验证第四层 workflowGuidance",
        workspaceRoot: kernel.workspaceA,
        preferences: {},
        idempotencyKey: "workflow-guidance-topic-0001",
      },
    }));

    const created = structuredContent<{
      run: { id: string; version: number; categories: string[] };
      workflowGuidance: WorkflowGuidance;
      reportingGuidance: ReportingGuidance;
    }>(await kernel.client.invoke({
      name: "research_create_run",
      arguments: {
        topicId: topic.topic.id,
        runType: "change",
        title: "改动引导 Run",
        goal: "验证创建返回体带改动引导",
        workspaceMode: "none",
        idempotencyKey: "workflow-guidance-run-0001",
        acceptance: ["返回体带 workflowGuidance"],
      },
    }));

    const guidance = created.workflowGuidance;
    // change Run 默认推荐 code-change Playbook + 自由叙事汇报指南
    expect(guidance.recommendedGuidanceIds).toEqual([
      "gent_wf_code_change",
      "gent_usage_narrative_report",
    ]);
    expect(created.reportingGuidance.recommendedGuidanceIds).toEqual([
      "gent_wf_code_change",
      "gent_usage_narrative_report",
    ]);
    // 小改动归 daily、不新建 Run：引导里必须明确说出来，而不是留给 Agent 猜测。
    expect(guidance.runTypeChoice.hint).toContain("daily");
    expect(guidance.runTypeChoice.daily).toContain("patch");
    // patch 优先并列出不适用 patch 的例外（迁移文件是最典型的一类）。
    expect(guidance.patchFirst.hint).toContain("patch");
    expect(guidance.patchFirst.exceptions.join()).toContain("迁移");
    // 小工作可以不建 worktree：模板必须可直接照抄，且指向已存在的 Run。
    expect(guidance.lightPatch.createPatch.tool).toBe("research_create_patch");
    expect(guidance.lightPatch.createPatch.arguments).toMatchObject({
      runId: created.run.id,
      expectedVersion: created.run.version,
      source: "official-dirty",
      validateAfterCreate: true,
    });
    // daily 承载多个 patch 时用自由叙事维护说明，不再强求「## 报告索引」。
    expect(guidance.dailyReport).toContain("README");
    expect(guidance.dailyReport).not.toContain("## 报告索引");

    const resumed = structuredContent<{
      workflowGuidance: WorkflowGuidance;
      reportingGuidance?: ReportingGuidance;
    }>(
      await kernel.client.invoke({
        name: "research_resume_run",
        arguments: { runId: created.run.id },
      }),
    );
    expect(resumed.workflowGuidance.lightPatch.createPatch.arguments.runId).toBe(created.run.id);
    expect(resumed.workflowGuidance.patchFirst.exceptions.length).toBeGreaterThan(0);
    expect(resumed.workflowGuidance.recommendedGuidanceIds).toEqual([
      "gent_wf_research_resume",
      "gent_usage_narrative_report",
    ]);
    expect(resumed.reportingGuidance?.recommendedGuidanceIds).toEqual([
      "gent_wf_research_resume",
      "gent_usage_narrative_report",
    ]);
  });

  it("workflow 参数写入去重后的 categories，并映射到对应 Playbook 且在 summary 回执中完整保留", async () => {
    kernel = await startTestKernel();
    const topic = structuredContent<{ topic: { id: string } }>(await kernel.client.invoke({
      name: "research_create_topic",
      arguments: {
        title: "Playbook 映射课题",
        goal: "验证 workflow 参数持久化与 summary 截断修复",
        workspaceRoot: kernel.workspaceA,
        preferences: {},
        idempotencyKey: "workflow-playbook-topic-0001",
      },
    }));

    const mcp = await connectTestClient(kernel.running.endpoint, TOKEN_A);
    try {
      // 通过默认 MCP（summary 模式）调用 research_create_run 并传入 workflow + 重复 categories
      const raw = await mcp.callTool({
        name: "research_create_run",
        arguments: {
          topicId: topic.topic.id,
          runType: "explore",
          workflow: "experiment-study",
          categories: ["experiment-study", "nlp"],
          title: "实验对比样板",
          goal: "验证 workflow 持久化与 summary 保留 narrativeFocus/recommendedGuidanceIds/nextRead",
          workspaceMode: "none",
          idempotencyKey: "workflow-playbook-run-0001",
        },
      });
      expect(raw.isError).not.toBe(true);
      const summaryOut = raw.structuredContent as {
        run: { id: string; categories: string[] };
        workflowGuidance: { recommendedGuidanceIds: string[] };
        reportingGuidance: {
          narrativeFocus: string;
          recommendedGuidanceIds: string[];
          nextRead?: GuidanceNextRead[];
        };
      };
      // 去重写入 categories，不需迁移数据库 schema
      expect(summaryOut.run.categories).toEqual(["experiment-study", "nlp"]);
      expect(summaryOut.workflowGuidance.recommendedGuidanceIds).toEqual([
        "gent_wf_experiment_study",
        "gent_usage_narrative_report",
      ]);
      // 默认 summary 回执绝不裁掉 narrativeFocus、recommendedGuidanceIds 与 nextRead
      expect(summaryOut.reportingGuidance.narrativeFocus).toContain("书面汇报");
      expect(summaryOut.reportingGuidance.recommendedGuidanceIds).toEqual([
        "gent_wf_experiment_study",
        "gent_usage_narrative_report",
      ]);
      expect(summaryOut.reportingGuidance.nextRead).toEqual([
        {
          tool: "research_get_guidance",
          arguments: { entryIds: ["gent_wf_experiment_study", "gent_usage_narrative_report"] },
          reason: expect.any(String),
        },
      ]);

      // 拉起带 experiment-study 类别的 Run 时，同时保留原 workflow Playbook 与 research-resume Playbook
      const resumedRaw = await mcp.callTool({
        name: "research_resume_run",
        arguments: { runId: summaryOut.run.id },
      });
      const resumedOut = resumedRaw.structuredContent as {
        workflowGuidance: { recommendedGuidanceIds: string[] };
        reportingGuidance: {
          narrativeFocus: string;
          recommendedGuidanceIds: string[];
          nextRead?: GuidanceNextRead[];
        };
      };
      expect(resumedOut.workflowGuidance.recommendedGuidanceIds).toEqual([
        "gent_wf_experiment_study",
        "gent_wf_research_resume",
        "gent_usage_narrative_report",
      ]);
      expect(resumedOut.reportingGuidance.narrativeFocus).toContain("书面汇报");
      expect(resumedOut.reportingGuidance.recommendedGuidanceIds).toEqual([
        "gent_wf_experiment_study",
        "gent_wf_research_resume",
        "gent_usage_narrative_report",
      ]);
      expect(resumedOut.reportingGuidance.nextRead?.map(item => item.arguments)).toEqual([
        { entryIds: ["gent_wf_experiment_study", "gent_wf_research_resume", "gent_usage_narrative_report"] },
      ]);
    } finally {
      await mcp.close();
    }
  });

  it("resolveRecommendedGuidanceIds 与 presentation summary 覆盖核心通用 Playbook 映射与 L4 透传", () => {
    // 文献调研 Playbook 已迁移至文献台插件，核心主干不再硬编码 literature-survey
    expect(resolveRecommendedGuidanceIds({ runType: "explore", workflow: "literature-survey", action: "create" }))
      .toEqual(["gent_usage_narrative_report"]);
    expect(resolveRecommendedGuidanceIds({ runType: "explore", categories: ["experiment-study"], action: "create" }))
      .toEqual(["gent_wf_experiment_study", "gent_usage_narrative_report"]);
    expect(resolveRecommendedGuidanceIds({ runType: "explore", workflow: "architecture-plan", action: "create" }))
      .toEqual(["gent_wf_architecture_plan", "gent_usage_narrative_report"]);
    expect(resolveRecommendedGuidanceIds({ runType: "change", action: "create" }))
      .toEqual(["gent_wf_code_change", "gent_usage_narrative_report"]);
    expect(resolveRecommendedGuidanceIds({ runType: "daily", workflow: "daily-maintenance", action: "create" }))
      .toEqual(["gent_usage_narrative_report"]);
    expect(resolveRecommendedGuidanceIds({ runType: "explore", action: "resume" }))
      .toEqual(["gent_wf_research_resume", "gent_usage_narrative_report"]);

    expect(resolveRecommendedGuidanceIds({ runType: "explore", action: "resume", readmeStatus: "complete" }))
      .toEqual(["gent_wf_research_resume"]);

    expect(buildGuidanceNextRead(["a", "b", " a", "c", "d", "e", "f"]).map(call => call.arguments))
      .toEqual([{ entryIds: ["a", "b", "c", "d", "e"] }, { entryId: "f" }]);
    const customHints: CustomL4Hint[] = [
      { id: "l4_1", title: "实验对照组必查", hint: "每次实验必须记录随机种子与对照组配置" },
    ];
    const nextRead = buildGuidanceNextRead(
      ["gent_wf_experiment_study", "gent_usage_narrative_report", "gent_custom_seed"],
      [{ ...customHints[0]!, recommendedEntryIds: ["gent_custom_seed"] }],
    );
    expect(nextRead[0]).toEqual({
      tool: "research_get_guidance",
      arguments: { entryIds: ["gent_wf_experiment_study", "gent_usage_narrative_report", "gent_custom_seed"] },
      reason: expect.stringContaining("实验对照组必查"),
    });

    const summarized = present("research_create_run", {
      run: { id: "run_1", runType: "explore", categories: ["experiment-study"] },
      workflowGuidance: {
        recommendedGuidanceIds: ["gent_wf_experiment_study", "gent_usage_narrative_report", "gent_custom_seed"],
        customHints,
        lightPatch: { createPatch: { tool: "research_create_patch", arguments: {} } },
      },
      reportingGuidance: {
        readmePath: "runs/explore/demo/README.md",
        readmeStatus: "pending",
        progressVersion: 1,
        scenario: "new-run",
        writeCount: 2,
        narrativeFocus: "写给研究者的自由叙事汇报",
        recommendedGuidanceIds: ["gent_wf_experiment_study", "gent_usage_narrative_report", "gent_custom_seed"],
        nextRead,
        reportPhases: [{ phase: "开局", when: "动手前", mustCover: ["背景"] }],
        hint: "先写后做",
      },
    }, true);
    expect(summarized.workflowGuidance).toMatchObject({
      recommendedGuidanceIds: ["gent_wf_experiment_study", "gent_usage_narrative_report", "gent_custom_seed"],
      customHints,
    });
    expect(summarized.reportingGuidance).toMatchObject({
      narrativeFocus: "写给研究者的自由叙事汇报",
      recommendedGuidanceIds: ["gent_wf_experiment_study", "gent_usage_narrative_report", "gent_custom_seed"],
      nextRead,
    });

    const patchSummary = present("research_apply_patch", {
      patch: { id: "pat_1", runId: "run_1", title: "test", status: "applied", affectedPaths: ["a.ts"] },
      applyGuidance: {
        state: "applied",
        hint: "已应用",
        facts: [],
        recoverySteps: [],
        customHints: [{ id: "l4_patch", title: "补丁复核", hint: "运行冒烟测试" }],
      },
    }, true);
    expect(patchSummary.applyGuidance).toMatchObject({
      customHints: [{ id: "l4_patch", title: "补丁复核", hint: "运行冒烟测试" }],
    });
  });

  it("自定义 L4 规则在 create_run / run_scaffold / resume_run 中注入 customHints 并合并推荐条目与 nextRead", async () => {
    const l4RuleMatcher: L4RuleMatcher = ctx => {
      if (ctx.trigger === "create_run" && ctx.runType === "explore") {
        return [{
          id: "l4_create_exp",
          title: "先定评估指标",
          hint: "开工前先写明主指标与失败判据",
          recommendedEntryIds: ["gent_user_metrics"],
        }];
      }
      if (ctx.trigger === "run_scaffold" && ctx.runType === "explore") {
        return [{
          id: "l4_scaffold_exp",
          title: "汇报附对照表",
          hint: "在结果节用 Markdown 表格列出基线与新方法指标",
          recommendedEntryIds: [],
        }];
      }
      if (ctx.trigger === "resume_run") {
        return [{
          id: "l4_resume_check",
          title: "恢复先看改动",
          hint: "先执行 git status 核对上次未提交内容",
          recommendedEntryIds: ["gent_user_resume_checklist"],
        }];
      }
      return [];
    };

    kernel = await startTestKernel({ l4RuleMatcher });
    const topic = structuredContent<{ topic: { id: string } }>(await kernel.client.invoke({
      name: "research_create_topic",
      arguments: {
        title: "自定义 L4 规则课题",
        goal: "验证 customHints 与 nextRead 端到端注入",
        workspaceRoot: kernel.workspaceA,
        preferences: {},
        idempotencyKey: "custom-l4-topic-0001",
      },
    }));

    const mcp = await connectTestClient(kernel.running.endpoint, TOKEN_A);
    try {
      const createdRaw = await mcp.callTool({
        name: "research_create_run",
        arguments: {
          topicId: topic.topic.id,
          runType: "explore",
          workflow: "experiment-study",
          title: "自定义 L4 规则验证",
          goal: "验证 create_run / run_scaffold / resume_run 注入",
          workspaceMode: "none",
          idempotencyKey: "custom-l4-run-0001",
        },
      });
      expect(createdRaw.isError).not.toBe(true);
      const created = createdRaw.structuredContent as {
        run: { id: string; directoryPath: string };
        workflowGuidance: { recommendedGuidanceIds: string[]; customHints?: CustomL4Hint[] };
        reportingGuidance: { recommendedGuidanceIds: string[]; nextRead?: GuidanceNextRead[] };
      };
      expect(created.workflowGuidance.customHints).toEqual([
        { id: "l4_create_exp", title: "先定评估指标", hint: "开工前先写明主指标与失败判据" },
      ]);
      expect(created.workflowGuidance.recommendedGuidanceIds).toContain("gent_user_metrics");
      expect(created.reportingGuidance.recommendedGuidanceIds).toContain("gent_user_metrics");
      expect(created.reportingGuidance.nextRead).toEqual(expect.arrayContaining([
        {
          tool: "research_get_guidance",
          arguments: { entryIds: created.reportingGuidance.recommendedGuidanceIds },
          reason: expect.stringContaining("先定评估指标"),
        },
      ]));

      const scaffoldReadme = await fs.readFile(path.join(created.run.directoryPath, "README.md"), "utf8");
      expect(scaffoldReadme).toContain("> **用户自定义汇报提醒**：");
      expect(scaffoldReadme).toContain("汇报附对照表");
      expect(scaffoldReadme).toContain("基线与新方法指标");

      const resumedRaw = await mcp.callTool({
        name: "research_resume_run",
        arguments: { runId: created.run.id },
      });
      expect(resumedRaw.isError).not.toBe(true);
      const resumed = resumedRaw.structuredContent as {
        workflowGuidance: { recommendedGuidanceIds: string[]; customHints?: CustomL4Hint[] };
        reportingGuidance?: { recommendedGuidanceIds: string[]; nextRead?: GuidanceNextRead[] };
      };
      expect(resumed.workflowGuidance.customHints).toEqual([
        { id: "l4_resume_check", title: "恢复先看改动", hint: "先执行 git status 核对上次未提交内容" },
      ]);
      expect(resumed.workflowGuidance.recommendedGuidanceIds).toContain("gent_user_resume_checklist");
      expect(resumed.reportingGuidance?.nextRead).toEqual(expect.arrayContaining([
        {
          tool: "research_get_guidance",
          arguments: { entryIds: resumed.reportingGuidance?.recommendedGuidanceIds },
          reason: expect.stringContaining("恢复先看改动"),
        },
      ]));
    } finally {
      await mcp.close();
    }
  });

  it("run-tools 在 list/create/get/resume 操作课题时通过 onCallerTopic 自动归因调用方课题", async () => {
    kernel = await startTestKernel();
    const topic = structuredContent<{ topic: { id: string } }>(await kernel.client.invoke({
      name: "research_create_topic",
      arguments: {
        title: "课题自动归因测试",
        goal: "验证 onCallerTopic 回调在 4 个 Run 工具上触发",
        workspaceRoot: kernel.workspaceA,
        preferences: {},
        idempotencyKey: "caller-topic-attr-0001",
      },
    })).topic;

    const handlers = new Map<string, (args: any) => Promise<CallToolResult>>();
    const registry: CoreRegistry = {
      registerTool(name, _def, handler) {
        handlers.set(name, handler as (args: any) => Promise<CallToolResult>);
      },
    };
    const onCallerTopic = vi.fn();
    registerRunTools(registry, {
      caller: { id: "agent-trace-test", kind: "external-agent" },
      service: kernel.runService,
      traceSink: kernel.traceSink,
      onCallerTopic,
    });

    await handlers.get("research_list_runs")!({
      view: "full",
      topicId: topic.id,
      includeArchived: true,
      limit: 20,
    });
    expect(onCallerTopic).toHaveBeenLastCalledWith("agent-trace-test", topic.id);

    const createdRes = await handlers.get("research_create_run")!({
      topicId: topic.id,
      runType: "change",
      title: "归因测试 Run",
      goal: "验证 create/get/resume 触发 onCallerTopic",
      categories: [],
      tags: [],
      workspaceMode: "none",
      idempotencyKey: "caller-topic-run-0001",
      acceptance: [],
      nonGoals: [],
    });
    const runId = (createdRes.structuredContent as { run: { id: string } }).run.id;
    expect(onCallerTopic).toHaveBeenLastCalledWith("agent-trace-test", topic.id);

    await handlers.get("research_get_run")!({ runId, checkDrift: false });
    await handlers.get("research_resume_run")!({ runId, claim: true });
    expect(onCallerTopic).toHaveBeenCalledTimes(4);
    expect(onCallerTopic.mock.calls.every(([c, t]) => c === "agent-trace-test" && t === topic.id)).toBe(true);
  });

  it("Run 根目录散文件或轮次过多时，get_run 与 resume_run 返回 L4 splitReminder 且 summary 模式完整透传", async () => {
    kernel = await startTestKernel();
    const topicRes = structuredContent<{ topic: { id: string } }>(await kernel.client.invoke({
      name: "research_create_topic",
      arguments: {
        title: "膨胀提醒课题",
        goal: "验证 L4 splitReminder 与 researchReminder",
        workspaceRoot: kernel.workspaceA,
        preferences: {},
        idempotencyKey: "split-reminder-topic-0001",
      },
    }));
    const topic = topicRes.topic;
    const created = structuredContent<{
      run: { id: string; directoryPath: string };
      workflowGuidance?: { researchReminder?: string; splitReminder?: string };
    }>(await kernel.client.invoke({
      name: "research_create_run",
      arguments: {
        topicId: topic.id,
        runType: "explore",
        title: "膨胀提醒测试 Run",
        goal: "验证干净 Run 不触发 splitReminder，散文件超阈值时触发",
        workflow: "research-ideation",
        idempotencyKey: "split-reminder-0001",
      },
    }));
    expect(created.workflowGuidance?.researchReminder).toContain("最强基线");
    expect(created.workflowGuidance?.splitReminder).toBeUndefined();

    // 干净 Run：get_run 与 resume_run 均不触发 splitReminder。
    const cleanGet = structuredContent<{ splitReminder?: string }>(await kernel.client.invoke({
      name: "research_get_run",
      arguments: { runId: created.run.id },
    }));
    expect(cleanGet.splitReminder).toBeUndefined();

    // 往 Run 根目录写入 22 个非标准散文件，模拟把过程文件直接平铺在根目录的膨胀场景。
    for (let i = 0; i < 22; i++) {
      await fs.writeFile(path.join(created.run.directoryPath, `loose-${i}.csv`), "a,b\n1,2\n", "utf8");
    }

    const bloatedGet = structuredContent<{ splitReminder?: string }>(await kernel.client.invoke({
      name: "research_get_run",
      arguments: { runId: created.run.id },
    }));
    expect(bloatedGet.splitReminder).toContain("rootLooseEntries=22");
    expect(bloatedGet.splitReminder).toContain("dashbear run archive");

    const bloatedResume = structuredContent<{
      workflowGuidance?: { researchReminder?: string; splitReminder?: string };
    }>(await kernel.client.invoke({
      name: "research_resume_run",
      arguments: { runId: created.run.id, note: "检查膨胀提醒透传" },
    }));
    expect(bloatedResume.workflowGuidance?.researchReminder).toContain("最强基线");
    expect(bloatedResume.workflowGuidance?.splitReminder).toContain("rootLooseEntries=22");
  });
});
