import { afterEach, describe, expect, it } from "vitest";
import { startTestKernel, structuredContent, type TestKernel } from "./helpers.js";

interface WorkflowGuidance {
  runTypeChoice: { hint: string; daily: string };
  patchFirst: { hint: string; exceptions: string[] };
  lightPatch: {
    hint: string;
    createPatch: { tool: string; arguments: Record<string, unknown> };
  };
  dailyReport: string;
}

let kernel: TestKernel | undefined;

afterEach(async () => {
  await kernel?.close();
  kernel = undefined;
});

describe("第四层改动引导", () => {
  it("创建与拉起 Run 时都返回改动分类与正式化建议", async () => {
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
      run: { id: string; version: number };
      workflowGuidance: WorkflowGuidance;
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
    // daily 承载多个 patch 时要逐 patch 维护说明。
    expect(guidance.dailyReport).toContain("README");

    const resumed = structuredContent<{ workflowGuidance: WorkflowGuidance }>(
      await kernel.client.invoke({
        name: "research_resume_run",
        arguments: { runId: created.run.id },
      }),
    );
    expect(resumed.workflowGuidance.lightPatch.createPatch.arguments.runId).toBe(created.run.id);
    expect(resumed.workflowGuidance.patchFirst.exceptions.length).toBeGreaterThan(0);
  });
});
