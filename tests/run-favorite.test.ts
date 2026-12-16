import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { structuredContent, startTestKernel, type TestKernel } from "./helpers.js";

let kernel: TestKernel | undefined;

afterEach(async () => {
  await kernel?.close();
  kernel = undefined;
});

interface RunView {
  id: string;
  version: number;
  favorite: boolean;
  lastActivityAt: string;
  status: string;
  directoryPath: string;
}

async function createTopic(k: TestKernel, key: string): Promise<string> {
  const topic = structuredContent<{ topic: { id: string } }>(await k.client.invoke({
    name: "research_create_topic",
    arguments: {
      title: "收藏标记测试",
      goal: "验证收藏是独立标记，不影响任何状态与队列",
      workspaceRoot: k.workspaceA,
      preferences: {},
      idempotencyKey: key,
    },
  }));
  return topic.topic.id;
}

async function createRun(k: TestKernel, topicId: string, title: string, key: string): Promise<RunView> {
  const created = structuredContent<{ run: RunView }>(await k.client.invoke({
    name: "research_create_run",
    arguments: {
      topicId,
      runType: "change",
      title,
      goal: "验证收藏不影响队列与计时",
      workspaceMode: "none",
      idempotencyKey: key,
      deliveryKey: key,
    },
  }));
  return created.run;
}

describe("Run 收藏标记", () => {
  it("收藏不改变状态、队列、版本与计时，也不写入 run.json", async () => {
    kernel = await startTestKernel();
    const k = kernel;
    const topicId = await createTopic(k, "favorite-topic-0001");
    const run = await createRun(k, topicId, "可收藏任务", "favorite-run-0001");
    expect(run.favorite).toBe(false);

    const before = structuredContent<{ run: RunView; summary: { queue: string } }>(
      await k.client.invoke({ name: "research_get_run", arguments: { runId: run.id } }),
    );

    const favorited = structuredContent<{ runId: string; favorite: boolean; version: number }>(
      await k.client.invoke({
        name: "research_set_run_favorite",
        arguments: { runId: run.id, favorite: true },
      }),
    );
    expect(favorited.runId).toBe(run.id);
    expect(favorited.favorite).toBe(true);
    // 收藏不引入乐观锁冲突：版本号保持不变。
    expect(favorited.version).toBe(before.run.version);

    const after = structuredContent<{ run: RunView; summary: { queue: string } }>(
      await k.client.invoke({ name: "research_get_run", arguments: { runId: run.id } }),
    );
    expect(after.run.favorite).toBe(true);
    expect(after.run.version).toBe(before.run.version);
    expect(after.run.status).toBe(before.run.status);
    expect(after.run.lastActivityAt).toBe(before.run.lastActivityAt);
    expect(after.summary.queue).toBe(before.summary.queue);

    // 收藏只存本机内核数据库：工作区里的 run.json 不出现该字段。
    const runJson = JSON.parse(await fs.readFile(path.join(run.directoryPath, "run.json"), "utf8")) as Record<string, unknown>;
    expect(runJson.favorite).toBeUndefined();

    const favorites = structuredContent<{ items: Array<{ run: RunView }> }>(
      await k.client.invoke({ name: "research_list_runs", arguments: { topicId, favorite: true } }),
    );
    expect(favorites.items.map(item => item.run.id)).toEqual([run.id]);

    const unfavorited = structuredContent<{ items: Array<{ run: RunView }> }>(
      await k.client.invoke({ name: "research_list_runs", arguments: { topicId, favorite: false } }),
    );
    expect(unfavorited.items.map(item => item.run.id)).not.toContain(run.id);

    const cleared = structuredContent<{ favorite: boolean }>(
      await k.client.invoke({
        name: "research_set_run_favorite",
        arguments: { runId: run.id, favorite: false },
      }),
    );
    expect(cleared.favorite).toBe(false);
  });

  it("归档后仍可收藏，批量清理范围只含归档且未收藏的 Run", async () => {
    kernel = await startTestKernel();
    const k = kernel;
    const topicId = await createTopic(k, "favorite-topic-0002");
    const kept = await createRun(k, topicId, "保留的归档任务", "favorite-run-0002");
    const removed = await createRun(k, topicId, "待清理的归档任务", "favorite-run-0003");

    for (const run of [kept, removed]) {
      const archived = await k.client.invoke({
        name: "research_archive_run",
        arguments: { runId: run.id, category: "daily", summary: "收藏范围测试" },
      });
      expect(archived.isError).toBeFalsy();
    }

    const favorited = structuredContent<{ favorite: boolean }>(
      await k.client.invoke({
        name: "research_set_run_favorite",
        arguments: { runId: kept.id, favorite: true },
      }),
    );
    expect(favorited.favorite).toBe(true);

    const targets = structuredContent<{ items: Array<{ run: RunView }> }>(
      await k.client.invoke({
        name: "research_list_runs",
        arguments: { topicId, status: "archived", favorite: false, includeArchived: true, limit: 100 },
      }),
    );
    expect(targets.items.map(item => item.run.id)).toEqual([removed.id]);

    // 被收藏的归档 Run 仍然照常留在已归档队列里。
    const archived = structuredContent<{ items: Array<{ run: RunView }> }>(
      await k.client.invoke({
        name: "research_list_runs",
        arguments: { topicId, queue: "archived", includeArchived: true, limit: 100 },
      }),
    );
    expect(archived.items.map(item => item.run.id).sort()).toEqual([kept.id, removed.id].sort());
  });
});
