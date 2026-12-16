import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { GuidanceService } from "../src/application/guidance-service.js";
import { BUILTIN_PHILOSOPHY_ENTRY_ID, isBuiltinGuidanceEntryId } from "../src/domain/guidance.js";
import type { CallerIdentity, TopicTrace } from "../src/domain/types.js";
import { KernelDatabase } from "../src/storage/database.js";
import { GuidanceRepository } from "../src/storage/guidance-repository.js";
import {
  connectTestClient,
  startTestKernel,
  structuredContent,
  TOKEN_UI,
  type TestKernel,
} from "./helpers.js";

let kernel: TestKernel | undefined;
const tempRoots: string[] = [];

const ui: CallerIdentity = { id: "ui-test", kind: "user-ui" };
const trace: TopicTrace = { traceId: "test-trace", step: () => undefined };

afterEach(async () => {
  await kernel?.close();
  kernel = undefined;
  while (tempRoots.length > 0) {
    await fs.rm(tempRoots.pop()!, { recursive: true, force: true });
  }
});

describe("内核内置经验条目的单一状态", () => {
  it("每次启动按仓库种子同步正文与元数据，用户条目不受影响", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "dashbear-guidance-builtin-"));
    tempRoots.push(root);
    const seedPath = path.join(root, "work-philosophy.md");
    const contentRoot = path.join(root, "guidance");
    await fs.writeFile(seedPath, "# 种子 v1\n\n第一版正文。\n", "utf8");
    const database = await KernelDatabase.open(path.join(root, "kernel.sqlite3"));
    database.initialize();
    const repository = new GuidanceRepository(database.connection);
    const service = new GuidanceService(database, { philosophyPath: seedPath });
    await service.initialize();

    const created = repository.findEntryById(BUILTIN_PHILOSOPHY_ENTRY_ID)!;
    expect(created.version).toBe(1);
    expect(created.builtin).toBe(true);
    expect(created.contentPath).toBe(`entries/${BUILTIN_PHILOSOPHY_ENTRY_ID}/v1.md`);

    const userEntry = await service.upsertEntry(ui, {
      categoryId: created.categoryId,
      slug: "user-owned",
      title: "用户条目",
      summary: "用户自己维护的经验。",
      content: "# 用户正文\n",
      taskTypes: [],
      stages: [],
      artifactTypes: [],
      triggers: [],
      prerequisites: [],
      acceptanceChecks: [],
      status: "active",
      source: "manual",
    }, trace);
    expect(userEntry.builtin).toBe(false);

    // 模拟偏离：正文文件被改写、元数据被改写，同时种子也更新为新版本。
    const v1Path = path.join(contentRoot, "entries", BUILTIN_PHILOSOPHY_ENTRY_ID, "v1.md");
    await fs.writeFile(v1Path, "# 被改坏的正文\n", "utf8");
    database.connection.prepare("UPDATE guidance_entries SET title = ?, status = ? WHERE id = ?")
      .run("用户改过的标题", "disabled", BUILTIN_PHILOSOPHY_ENTRY_ID);
    await fs.writeFile(seedPath, "# 种子 v2\n\n第二版正文。\n", "utf8");

    await service.initialize();

    const synced = repository.findEntryById(BUILTIN_PHILOSOPHY_ENTRY_ID)!;
    expect(synced.version).toBe(2);
    expect(synced.title).toBe("DashBear 对外科研设计哲学");
    expect(synced.status).toBe("active");
    expect(synced.source).toBe("builtin");
    expect(synced.contentPath).toBe(`entries/${BUILTIN_PHILOSOPHY_ENTRY_ID}/v2.md`);
    const syncedContent = await fs.readFile(
      path.join(contentRoot, "entries", BUILTIN_PHILOSOPHY_ENTRY_ID, "v2.md"),
      "utf8",
    );
    expect(syncedContent).toBe("# 种子 v2\n\n第二版正文。\n");
    // 旧版本正文保留为历史，不删除。
    await expect(fs.readFile(v1Path, "utf8")).resolves.toContain("被改坏的正文");

    const untouched = repository.findEntryById(userEntry.id)!;
    expect(untouched.version).toBe(1);
    expect(untouched.title).toBe("用户条目");

    // 没有偏离时再次启动不产生新版本。
    await service.initialize();
    expect(repository.findEntryById(BUILTIN_PHILOSOPHY_ENTRY_ID)!.version).toBe(2);

    await expect(service.upsertEntry(ui, {
      entryId: BUILTIN_PHILOSOPHY_ENTRY_ID,
      expectedVersion: 2,
      categoryId: synced.categoryId,
      slug: "work-philosophy",
      title: "试图改写",
      summary: "不应写入",
      content: "# 不应写入\n",
      taskTypes: [],
      stages: [],
      artifactTypes: [],
      triggers: [],
      prerequisites: [],
      acceptanceChecks: [],
      status: "active",
      source: "manual",
    }, trace)).rejects.toMatchObject({ code: "GUIDANCE_BUILTIN_READONLY" });

    database.close();
  });

  it("读取结果标记 builtin，管理台写入内置条目被拒绝", async () => {
    kernel = await startTestKernel();
    const uiClient = await connectTestClient(kernel.running.endpoint, TOKEN_UI);
    try {
      const admin = structuredContent<{
        categories: Array<{
          entries: Array<{ id: string; categoryId: string; version: number; builtin: boolean }>;
        }>;
      }>(await uiClient.invoke({
        name: "research_get_guidance",
        arguments: { category: "admin", entryIds: [] },
      }));
      const entries = admin.categories.flatMap(category => category.entries);
      const builtin = entries.find(entry => entry.id === BUILTIN_PHILOSOPHY_ENTRY_ID)!;
      expect(builtin.builtin).toBe(true);
      expect(entries.filter(entry => isBuiltinGuidanceEntryId(entry.id))
        .every(entry => entry.builtin === true)).toBe(true);
      expect(entries.filter(entry => !isBuiltinGuidanceEntryId(entry.id))
        .every(entry => entry.builtin === false)).toBe(true);

      const rejected = await uiClient.invoke({
        name: "research_upsert_guidance_entry",
        arguments: {
          entryId: builtin.id,
          expectedVersion: builtin.version,
          categoryId: builtin.categoryId,
          slug: "work-philosophy",
          title: "试图改写内置条目",
          summary: "不应写入",
          content: "# 不应写入\n",
          taskTypes: [],
          stages: [],
          artifactTypes: [],
          triggers: [],
          prerequisites: [],
          acceptanceChecks: [],
          status: "active",
          source: "manual",
        },
      });
      expect(rejected.isError).toBe(true);
      const text = rejected.content
        .filter(block => block.type === "text")
        .map(block => block.text)
        .join("\n");
      expect(text).toContain("GUIDANCE_BUILTIN_READONLY");

      const after = structuredContent<{
        categories: Array<{ entries: Array<{ id: string; version: number; title: string }> }>;
      }>(await uiClient.invoke({
        name: "research_get_guidance",
        arguments: { category: "admin", entryIds: [] },
      }));
      const unchanged = after.categories.flatMap(category => category.entries)
        .find(entry => entry.id === BUILTIN_PHILOSOPHY_ENTRY_ID)!;
      expect(unchanged.version).toBe(builtin.version);
      expect(unchanged.title).toBe("DashBear 对外科研设计哲学");

      const userCreated = structuredContent<{ entry: { id: string; builtin: boolean } }>(
        await uiClient.invoke({
          name: "research_upsert_guidance_entry",
          arguments: {
            categoryId: builtin.categoryId,
            slug: "user-owned-entry",
            title: "用户条目",
            summary: "用户自己维护的经验。",
            content: "# 用户正文\n",
            taskTypes: [],
            stages: [],
            artifactTypes: [],
            triggers: [],
            prerequisites: [],
            acceptanceChecks: [],
            status: "active",
            source: "manual",
          },
        }),
      );
      expect(userCreated.entry.builtin).toBe(false);
    } finally {
      await uiClient.close();
    }
  });
});
