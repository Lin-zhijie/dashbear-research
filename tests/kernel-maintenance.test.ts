import { afterEach, describe, expect, it, vi } from "vitest";
import { createKernelMaintenance } from "../src/application/kernel-maintenance.js";
import { defaultRunSettings } from "../src/application/run-settings.js";
import type { TopicRecord } from "../src/domain/types.js";
import { structuredContent, startTestKernel, type TestKernel } from "./helpers.js";

let kernel: TestKernel | undefined;

afterEach(async () => {
  vi.restoreAllMocks();
  await kernel?.close();
  kernel = undefined;
});

function fakeTopic(id: string): TopicRecord {
  return {
    id,
    title: id,
    goal: id,
    workspaceRoot: `D:\\fake\\${id}`,
    workspaceKey: `d:\\fake\\${id}`,
    status: "active",
    preferences: {},
    version: 1,
    createdAt: "2026-12-29T00:00:00.000Z",
    updatedAt: "2026-12-29T00:00:00.000Z",
  };
}

describe("kernel background maintenance", () => {
  it("runs startup sync -> suspend -> auto-archive -> cleanup asynchronously without blocking start()", async () => {
    const order: string[] = [];
    let releaseArchive!: () => void;
    const archiveGate = new Promise<void>(resolve => {
      releaseArchive = resolve;
    });

    const maintenance = createKernelMaintenance({
      loadSettings: async () => ({ ...defaultRunSettings, cleanupEnabled: true }),
      setGovernanceDefaults: () => {
        order.push("defaults");
      },
      listActiveTopics: () => [fakeTopic("top_1"), fakeTopic("top_2")],
      syncTopic: async topic => {
        order.push(`sync:${topic.id}`);
      },
      suspendSweep: async () => {
        order.push("suspend");
        return { suspended: [], skipped: [] };
      },
      autoArchiveSweep: async () => {
        order.push("autoArchive:start");
        await archiveGate;
        order.push("autoArchive:done");
        return { archived: [{ runId: "run_1" }], skipped: [] };
      },
      cleanupSweep: async () => {
        order.push("cleanup");
      },
      logEvent: event => {
        order.push(`log:${event}`);
      },
      tickIntervalMs: 60_000,
    });

    maintenance.start();
    // start() 立即返回，不等待慢速归档，确保 MCP 监听与握手不被阻塞。
    expect(order).toEqual([]);

    // 等待队列推进到 autoArchive 卡住的位置。
    await vi.waitFor(() => {
      expect(order).toContain("autoArchive:start");
    });
    expect(order).toEqual([
      "defaults",
      "sync:top_1",
      "sync:top_2",
      "suspend",
      "log:run.suspend_sweep",
      "autoArchive:start",
    ]);

    releaseArchive();
    await maintenance.waitIdle();
    maintenance.stop();

    expect(order).toEqual([
      "defaults",
      "sync:top_1",
      "sync:top_2",
      "suspend",
      "log:run.suspend_sweep",
      "autoArchive:start",
      "autoArchive:done",
      "log:run.auto_archive_sweep",
      "cleanup",
    ]);
  });

  it("stops between topics/sweeps when stop() is called during maintenance", async () => {
    const order: string[] = [];
    let releaseFirstSync!: () => void;
    const gate = new Promise<void>(resolve => {
      releaseFirstSync = resolve;
    });

    const maintenance = createKernelMaintenance({
      loadSettings: async () => ({ ...defaultRunSettings, cleanupEnabled: true }),
      setGovernanceDefaults: () => undefined,
      listActiveTopics: () => [fakeTopic("top_1"), fakeTopic("top_2")],
      syncTopic: async topic => {
        order.push(`sync:${topic.id}`);
        if (topic.id === "top_1") await gate;
      },
      suspendSweep: async () => {
        order.push("suspend");
        return { suspended: [], skipped: [] };
      },
      autoArchiveSweep: async () => {
        order.push("autoArchive");
        return { archived: [], skipped: [] };
      },
      cleanupSweep: async () => {
        order.push("cleanup");
      },
      logEvent: () => undefined,
      tickIntervalMs: 60_000,
    });

    maintenance.start();
    await vi.waitFor(() => {
      expect(order).toEqual(["sync:top_1"]);
    });

    maintenance.stop();
    releaseFirstSync();
    await maintenance.waitIdle();

    expect(order).toEqual(["sync:top_1"]);
  });

  it("serializes concurrent auto-archive and explicit archive on the same run without crashing", async () => {
    const k = kernel = await startTestKernel();
    const { topic } = structuredContent<{ topic: { id: string } }>(await k.client.invoke({
      name: "research_create_topic",
      arguments: {
        title: "并发归档测试",
        goal: "验证后台自动归档与并发调用不冲突",
        workspaceRoot: k.workspaceA,
        preferences: {},
        idempotencyKey: "concurrent-archive-topic",
      },
    }));
    const { run } = structuredContent<{ run: { id: string } }>(await k.client.invoke({
      name: "research_create_run",
      arguments: {
        topicId: topic.id,
        runType: "change",
        title: "到期任务",
        goal: "同时触发自动归档与手动归档",
        workspaceMode: "none",
        idempotencyKey: "concurrent-archive-run",
      },
    }));

    const future = new Date("2099-01-01T00:00:00.000Z");
    const [sweepA, sweepB, explicit] = await Promise.all([
      k.autoArchiveService.sweep({ topicIds: [topic.id], now: future }),
      k.autoArchiveService.sweep({ topicIds: [topic.id], now: future }),
      k.client.invoke({
        name: "research_archive_run",
        arguments: { runId: run.id, category: "adopted", summary: "并发手动归档" },
      }),
    ]);

    const explicitResult = structuredContent<{ runId: string; archivePath: string }>(explicit);
    expect(explicitResult.runId).toBe(run.id);
    expect(explicitResult.archivePath).toBeTruthy();
    expect(sweepA.archived.length + sweepB.archived.length).toBeLessThanOrEqual(1);
    const archivedErrors = [...sweepA.skipped, ...sweepB.skipped].filter(
      item => !item.reason.includes("状态已变化"),
    );
    expect(archivedErrors).toEqual([]);
  });
});
