import { afterEach, describe, expect, it } from "vitest";
import { structuredContent, startTestKernel, type TestKernel } from "./helpers.js";

let kernel: TestKernel | undefined;

afterEach(async () => {
  await kernel?.close();
  kernel = undefined;
});

const trace = { traceId: "archive-dry-run", step() {} };

describe("归档 dry-run 无副作用", { timeout: 30000 }, () => {
  it("dry-run 不改变 active Run，真实归档时直接迁移为 archived", async () => {
    const k = await startTestKernel();
    kernel = k;
    const caller = {
      id: "agent-a",
      kind: "external-agent" as const,
    };
    const topic = (await k.service.createTopic(caller, {
      title: "dry-run 无副作用",
      goal: "验证 dry-run 不修改 Run",
      workspaceRoot: k.workspaceA,
      preferences: {},
      idempotencyKey: `topic-${Date.now()}-${Math.random()}`,
    }, trace)).topic;
    const created = structuredContent<{ run: { id: string } }>(await k.client.invoke({
      name: "research_create_run",
      arguments: {
        topicId: topic.id,
        runType: "change",
        title: "dry-run",
        goal: "验证 dry-run 不修改 Run",
        workspaceMode: "none",
        idempotencyKey: `run-${Date.now()}-${Math.random()}`,
      },
    }));
    const runId = created.run.id;

    const preview = structuredContent<{ dryRun: boolean; archivePath: string | null }>(
      await k.client.invoke({
        name: "research_archive_run",
        arguments: { runId, category: "adopted", dryRun: true },
      }),
    );
    expect(preview.dryRun).toBe(true);
    expect(preview.archivePath).toContain("adopted");

    const afterPreview = structuredContent<{ run: { status: string } }>(
      await k.client.invoke({ name: "research_get_run", arguments: { runId } }),
    );
    expect(afterPreview.run.status).toBe("active");

    const archived = structuredContent<{ dryRun: boolean; archivePath: string | null }>(await k.client.invoke({
      name: "research_archive_run",
      arguments: { runId, category: "adopted" },
    }));
    expect(archived.dryRun).toBe(false);
    expect(archived.archivePath).toContain("adopted");

    const afterArchive = structuredContent<{ run: { status: string } }>(
      await k.client.invoke({ name: "research_get_run", arguments: { runId } }),
    );
    expect(afterArchive.run.status).toBe("archived");
  });
});
