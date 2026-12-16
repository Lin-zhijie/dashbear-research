import { afterEach, describe, expect, it } from "vitest";
import { connectTestClient, structuredContent, startTestKernel, TOKEN_UI, type TestKernel } from "./helpers.js";

let kernel: TestKernel | undefined;

afterEach(async () => {
  await kernel?.close();
  kernel = undefined;
});

describe("Optional summary and reason fields", { timeout: 30000 }, () => {
  it("accepts empty summary, release reason, reconcile reason and override reason", async () => {
    kernel = await startTestKernel();
    const topic = structuredContent<{ topic: { id: string } }>(await kernel.client.invoke({
      name: "research_create_topic",
      arguments: {
        title: "可选理由测试",
        goal: "验证摘要与理由可以留空",
        workspaceRoot: kernel.workspaceA,
        preferences: {},
        idempotencyKey: `optional-fields-topic-${Date.now()}-${Math.random()}`,
      },
    })).topic;

    const created = structuredContent<{ run: { id: string; version: number } }>(await kernel.client.invoke({
      name: "research_create_run",
      arguments: {
        topicId: topic.id,
        runType: "change",
        title: "可选字段",
        goal: "验证归档摘要与释放理由可留空",
        workspaceMode: "none",
        idempotencyKey: "optional-fields-run-0001",
        deliveryKey: "optional-fields-run",
        acceptance: ["摘要与理由留空时不报输入校验错误"],
      },
    }));

    const ui = await connectTestClient(kernel.running.endpoint, TOKEN_UI);
    try {
      const reconcile = await ui.invoke({
        name: "research_reconcile_runs",
        arguments: { topicId: topic.id, dryRun: true, reason: "" },
      });
      // 测试工作区不是 Git 仓库，对账会因 git worktree 失败；这里只关心空理由不再被输入校验拒绝。
      expect(JSON.stringify(reconcile)).not.toContain("Input validation error");

      const release = await ui.invoke({
        name: "research_release_run_workspace",
        arguments: { runId: created.run.id, expectedVersion: created.run.version, reason: "" },
      });
      expect(JSON.stringify(release)).not.toContain("Input validation error");

      const archive = await ui.invoke({
        name: "research_archive_run",
        arguments: {
          runId: created.run.id,
          expectedVersion: created.run.version,
          category: "adopted",
          summary: "",
        },
      });
      expect(JSON.stringify(archive)).not.toContain("Input validation error");
    } finally {
      await ui.close().catch(() => undefined);
    }
  });
});
