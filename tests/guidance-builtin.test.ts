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
const agent: CallerIdentity = { id: "agent-test", kind: "external-agent" };
const trace: TopicTrace = { traceId: "test-trace", step: () => undefined };

afterEach(async () => {
  await kernel?.close();
  kernel = undefined;
  while (tempRoots.length > 0) {
    await fs.rm(tempRoots.pop()!, { recursive: true, force: true });
  }
});

describe("内核内置经验条目的同步、用户覆写与恢复默认", () => {
  it("未覆写的内置条目按种子同步，管理台覆写后受保护并可一键恢复出厂默认", async () => {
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
    expect(created.overridden).toBe(false);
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
    expect(userEntry.overridden).toBe(false);

    // 模拟偏离（source 仍是 builtin）：正文文件被改写、元数据被改写，同时种子也更新为新版本。
    const v1Path = path.join(contentRoot, "entries", BUILTIN_PHILOSOPHY_ENTRY_ID, "v1.md");
    await fs.writeFile(v1Path, "# 被改坏的正文\n", "utf8");
    database.connection.prepare("UPDATE guidance_entries SET title = ?, status = ? WHERE id = ?")
      .run("数据库直改的标题", "disabled", BUILTIN_PHILOSOPHY_ENTRY_ID);
    await fs.writeFile(seedPath, "# 种子 v2\n\n第二版正文。\n", "utf8");

    await service.initialize();

    const synced = repository.findEntryById(BUILTIN_PHILOSOPHY_ENTRY_ID)!;
    expect(synced.version).toBe(2);
    expect(synced.title).toBe("DashBear 对外科研设计哲学");
    expect(synced.status).toBe("active");
    expect(synced.source).toBe("builtin");
    expect(synced.overridden).toBe(false);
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

    // Agent 无权写入内置条目。
    await expect(service.upsertEntry(agent, {
      entryId: BUILTIN_PHILOSOPHY_ENTRY_ID,
      expectedVersion: 2,
      categoryId: synced.categoryId,
      slug: "work-philosophy",
      title: "Agent 不应写入",
      summary: "Agent 无权写入",
      content: "# 不应写入\n",
      taskTypes: [],
      stages: [],
      artifactTypes: [],
      triggers: [],
      prerequisites: [],
      acceptanceChecks: [],
      status: "active",
      source: "manual",
    }, trace)).rejects.toMatchObject({ code: "PERMISSION_DENIED" });

    // 管理台（user-ui）可以自由覆写内置条目，source 自动标记为 builtin-override。
    const overridden = await service.upsertEntry(ui, {
      entryId: BUILTIN_PHILOSOPHY_ENTRY_ID,
      expectedVersion: 2,
      categoryId: synced.categoryId,
      slug: "work-philosophy",
      title: "用户定制总纲",
      summary: "自定义行动总纲。",
      content: "# 用户定制版总纲\n\n优先采用团队约定。\n",
      taskTypes: ["general"],
      stages: [],
      artifactTypes: [],
      triggers: ["自定义触发"],
      prerequisites: [],
      acceptanceChecks: [],
      status: "active",
      source: "manual",
    }, trace);
    expect(overridden.version).toBe(3);
    expect(overridden.builtin).toBe(true);
    expect(overridden.overridden).toBe(true);
    expect(overridden.source).toBe("builtin-override");
    expect(overridden.builtinContent).toBe("# 种子 v2\n\n第二版正文。\n");
    expect(overridden.builtinUpdateAvailable).toBe(false);

    // bootstrap.philosophy 必须返回用户的覆写正文。
    const bootstrapAfterOverride = await service.query(agent, {
      category: "bootstrap",
      entryIds: [],
    }, trace);
    expect(bootstrapAfterOverride.philosophy).toBe("# 用户定制版总纲\n\n优先采用团队约定。\n");

    // 即使磁盘种子更新到 v3，启动同步也绝不覆盖 builtin-override！
    await fs.writeFile(seedPath, "# 种子 v3\n\n第三版官方正文。\n", "utf8");
    await service.initialize();
    const stillOverridden = repository.findEntryById(BUILTIN_PHILOSOPHY_ENTRY_ID)!;
    expect(stillOverridden.version).toBe(3);
    expect(stillOverridden.source).toBe("builtin-override");
    expect(stillOverridden.title).toBe("用户定制总纲");

    // admin 视图能拿到出厂版正文，并提示官方有新版可对比。
    const admin = await service.query(ui, { category: "admin", entryIds: [] }, trace);
    expect(admin.mode).toBe("admin");
    if (admin.mode === "admin") {
      const adminEntry = admin.categories
        .flatMap(category => category.entries)
        .find(entry => entry.id === BUILTIN_PHILOSOPHY_ENTRY_ID)!;
      expect(adminEntry.builtin).toBe(true);
      expect(adminEntry.overridden).toBe(true);
      expect(adminEntry.content).toBe("# 用户定制版总纲\n\n优先采用团队约定。\n");
      expect(adminEntry.builtinContent).toBe("# 种子 v3\n\n第三版官方正文。\n");
      expect(adminEntry.builtinUpdateAvailable).toBe(true);
    }

    // 一键恢复出厂默认：版本递增，恢复种子元数据与 v3 正文，source 回到 builtin。
    const reset = await service.resetBuiltinEntry(ui, BUILTIN_PHILOSOPHY_ENTRY_ID, trace);
    expect(reset.version).toBe(4);
    expect(reset.source).toBe("builtin");
    expect(reset.builtin).toBe(true);
    expect(reset.overridden).toBe(false);
    expect(reset.title).toBe("DashBear 对外科研设计哲学");
    expect(reset.content).toBe("# 种子 v3\n\n第三版官方正文。\n");
    expect(reset.builtinUpdateAvailable).toBe(false);

    const bootstrapAfterReset = await service.query(agent, {
      category: "bootstrap",
      entryIds: [],
    }, trace);
    expect(bootstrapAfterReset.philosophy).toBe("# 种子 v3\n\n第三版官方正文。\n");

    database.close();
  });

  it("管理台可通过 HTTP 覆写、对比出厂版并恢复内置条目，Agent 仍被拒绝", async () => {
    kernel = await startTestKernel();
    const uiClient = await connectTestClient(kernel.running.endpoint, TOKEN_UI);
    try {
      const admin = structuredContent<{
        categories: Array<{
          entries: Array<{
            id: string;
            categoryId: string;
            version: number;
            builtin: boolean;
            overridden?: boolean;
            builtinContent?: string;
            content?: string;
          }>;
        }>;
      }>(await uiClient.invoke({
        name: "research_get_guidance",
        arguments: { category: "admin", entryIds: [] },
      }));
      const entries = admin.categories.flatMap(category => category.entries);
      const builtin = entries.find(entry => entry.id === BUILTIN_PHILOSOPHY_ENTRY_ID)!;
      expect(builtin.builtin).toBe(true);
      expect(builtin.overridden).toBe(false);
      expect(builtin.builtinContent).toBe(builtin.content);
      expect(entries.filter(entry => isBuiltinGuidanceEntryId(entry.id))
        .every(entry => entry.builtin === true)).toBe(true);
      expect(entries.filter(entry => !isBuiltinGuidanceEntryId(entry.id))
        .every(entry => entry.builtin === false)).toBe(true);

      // 管理台覆写内置条目成功，且 Agent 读到的 bootstrap.philosophy 立即变为覆写版。
      const overridden = structuredContent<{
        entry: { id: string; version: number; builtin: boolean; overridden: boolean; source: string; content: string };
      }>(await uiClient.invoke({
        name: "research_upsert_guidance_entry",
        arguments: {
          entryId: builtin.id,
          expectedVersion: builtin.version,
          categoryId: builtin.categoryId,
          slug: "work-philosophy",
          title: "定制版行动总纲",
          summary: "团队定制的 DashBear 行动总纲。",
          content: "# 定制版行动总纲\n\n这是用户覆写后的正文。\n",
          taskTypes: ["general"],
          stages: [],
          artifactTypes: [],
          triggers: ["开始任务"],
          prerequisites: [],
          acceptanceChecks: [],
          status: "active",
          source: "manual",
        },
      }));
      expect(overridden.entry.builtin).toBe(true);
      expect(overridden.entry.overridden).toBe(true);
      expect(overridden.entry.source).toBe("builtin-override");
      expect(overridden.entry.version).toBe(builtin.version + 1);

      const bootstrap = structuredContent<{ philosophy?: string }>(await kernel.client.invoke({
        name: "research_get_guidance",
        arguments: { category: "bootstrap", entryIds: [] },
      }));
      expect(bootstrap.philosophy).toContain("这是用户覆写后的正文");

      // Agent 调用 desktop reset 路由被拒绝。
      const agentReset = await kernel.client.invoke({
        name: "research_reset_guidance_entry",
        arguments: { entryId: builtin.id },
      });
      expect(agentReset.isError).toBe(true);

      // 管理台调用 reset 恢复出厂默认。
      const reset = structuredContent<{
        entry: { id: string; version: number; builtin: boolean; overridden: boolean; source: string; content: string };
      }>(await uiClient.invoke({
        name: "research_reset_guidance_entry",
        arguments: { entryId: builtin.id },
      }));
      expect(reset.entry.source).toBe("builtin");
      expect(reset.entry.overridden).toBe(false);
      expect(reset.entry.version).toBe(overridden.entry.version + 1);
      expect(reset.entry.content).toBe(builtin.builtinContent);

      const userCreated = structuredContent<{ entry: { id: string; builtin: boolean; overridden: boolean } }>(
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
      expect(userCreated.entry.overridden).toBe(false);
    } finally {
      await uiClient.close();
    }
  });
});
