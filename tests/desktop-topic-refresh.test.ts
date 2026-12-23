import { afterEach, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { TopicRepository } from "../src/storage/topic-repository.js";
import { connectTestClient, startTestKernel, structuredContent, TOKEN_UI } from "./helpers.js";
import { buildTopicIndex, parseTopicLibrary, searchTopics } from "../desktop/renderer-src/topic-library.js";
import { parseTabsState, parsePinnedTopics } from "../desktop/renderer-src/topic-tabs.js";
import { createTopicRefresh, watchAllTopics } from "../desktop/renderer-src/topic-refresh.js";

const topics = Array.from({ length: 100 }, (_, n) => ({
  id: String(n), title: "课题 " + n, goal: "", workspaceRoot: "/topics/" + n, status: "active", version: 1,
}));

afterEach(() => vi.useRealTimers());

const { listActiveTopics } = createRequire(import.meta.url)("../desktop/lib/topic-list.cjs") as {
  listActiveTopics: (read: (input: { cursor?: string; status: string; limit: number }) => Promise<unknown>) =>
    Promise<{ items: typeof topics }>;
};

it("follows real kernel cursors across 201 active topics with identical update timestamps", async () => {
  const kernel = await startTestKernel();
  try {
    const repo = new TopicRepository(kernel.database.connection);
    const createdAt = new Date().toISOString();
    const ids = Array.from({ length: 201 }, () => "top_" + randomUUID());
    kernel.database.immediate(() => {
      for (const id of ids) {
        const root = path.join(kernel.tempRoot, id);
        repo.insert({ id, title: id, goal: "", workspaceRoot: root, workspaceRealpath: root, workspaceKey: root,
          ownerId: "test", ownerKind: "external-agent", preferences: {}, createdAt });
      }
    });
    const sizes: number[] = [];
    const { items } = await listActiveTopics(async input => {
      const page = structuredContent<{ items: typeof topics; nextCursor?: string }>(
        await kernel.client.invoke({ name: "research_list_topics", arguments: input }),
      );
      sizes.push(page.items.length);
      return page;
    });
    expect(sizes).toEqual([100, 100, 1]);
    expect(items.map(t => t.id)).toEqual(ids.sort().reverse());
  } finally {
    await kernel.close();
  }
});

it("reads every cursor in order before restoring tabs, pins and search, including records past 200", async () => {
  const rows = Array.from({ length: 231 }, (_, i) => ({ ...topics[0], id: String(i), title: "项目 " + i }));
  const read = vi.fn()
    .mockResolvedValueOnce({ items: rows.slice(0, 100), nextCursor: "one" })
    .mockResolvedValueOnce({ items: rows.slice(99, 199), nextCursor: "two" })
    .mockResolvedValueOnce({ items: rows.slice(199) });
  const { items } = await listActiveTopics(read);
  const first = { status: "active", limit: 100 };
  expect(read.mock.calls).toEqual([[first], [{ ...first, cursor: "one" }], [{ ...first, cursor: "two" }]]);
  expect(items).toEqual(rows);
  const ids = items.map(t => t.id);
  const tabs = { open: ["1", "230"], active: "230" };
  expect(parseTabsState(tabs, ids)).toEqual(tabs);
  const pinned = parsePinnedTopics(["230"], ids);
  const index = buildTopicIndex(items, parseTopicLibrary(null), pinned);
  expect(index[0]?.topic.id).toBe("230");
  expect(searchTopics(index, "项目 230")).toEqual([index[0]]);
});

it("fails closed on incomplete page data and looping cursors, and allows an empty final page", async () => {
  await expect(listActiveTopics(async () => ({ items: topics, nextCursor: "loop" }))).rejects.toThrow(/游标/);
  await expect(listActiveTopics(async () => ({ items: [], nextCursor: "next" }))).rejects.toThrow(/游标/);
  await expect(listActiveTopics(async () => ({}))).rejects.toThrow(/不完整/);
  await expect(listActiveTopics(async () => ({ items: [{}] }))).rejects.toThrow(/标识/);
  expect(await listActiveTopics(async () => ({ topics: [] }))).toEqual({ items: [] });
});

it("never reconciles a partial list or surfaces a superseded pagination error", async () => {
  let reject!: (error: Error) => void;
  const slow = new Promise<never>((_, fail) => { reject = fail; });
  const read = vi.fn()
    .mockResolvedValueOnce({ items: topics, nextCursor: "later" })
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ items: topics, nextCursor: "stale" })
    .mockReturnValueOnce(slow)
    .mockResolvedValueOnce({ items: topics.slice(0, 5) });
  const apply = vi.fn(), failure = vi.fn();
  const refresh = createTopicRefresh(() => listActiveTopics(read), apply, failure);
  await refresh();
  expect(apply).not.toHaveBeenCalled();
  expect(failure).toHaveBeenCalledOnce();
  const stale = refresh(true);
  await Promise.resolve();
  await refresh(true);
  reject(new Error("old response"));
  await stale;
  expect(failure).toHaveBeenCalledOnce();
  expect(apply).toHaveBeenCalledExactlyOnceWith(topics.slice(0, 5));
});

it("短时反复打开切换器不重复拉取分页，显式刷新、过期和写入后重新核对", async () => {
  vi.useFakeTimers();
  const read = vi.fn(async () => ({ items: topics }));
  const refresh = createTopicRefresh(read, () => {});
  await refresh();
  for (let i = 0; i < 10; i++) await refresh.forSwitcher();
  expect(read).toHaveBeenCalledTimes(1);
  await refresh(true);
  vi.advanceTimersByTime(5001);
  await refresh.forSwitcher();
  refresh.invalidate();
  await refresh.forSwitcher();
  expect(read).toHaveBeenCalledTimes(4);
});

it("reads on every entry and visible interval, without polling after leaving", async () => {
  vi.useFakeTimers();
  const page = Object.assign(new EventTarget(), { hidden: false });
  const read = vi.fn(async () => ({ items: topics }));
  const apply = vi.fn();
  const refresh = createTopicRefresh(read, apply);
  const leave = watchAllTopics(refresh, page);
  expect(read).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(30_000);
  expect(apply).toHaveBeenCalledTimes(2);
  page.hidden = true;
  await vi.advanceTimersByTimeAsync(90_000);
  expect(read).toHaveBeenCalledTimes(2);
  page.hidden = false;
  page.dispatchEvent(new Event("visibilitychange"));
  expect(read).toHaveBeenCalledTimes(3);
  leave();
  await vi.advanceTimersByTimeAsync(60_000);
  page.dispatchEvent(new Event("visibilitychange"));
  expect(read).toHaveBeenCalledTimes(3);
  for (let i = 0; i < 10; i++) watchAllTopics(refresh, page)();
  expect(read).toHaveBeenCalledTimes(13);
});

it("does not let a delayed snapshot undo a rename or start another page scan", async () => {
  let finish!: (page: { items: typeof topics }) => void;
  const slow = new Promise<{ items: typeof topics }>(resolve => { finish = resolve; });
  const updated = { ...topics[0]!, title: "新名称", version: 2 };
  const read = vi.fn().mockReturnValueOnce(slow).mockResolvedValueOnce({ items: [updated] });
  const apply = vi.fn();
  const refresh = createTopicRefresh(read, apply);
  const old = refresh();
  refresh.invalidate();
  expect(read).toHaveBeenCalledOnce();
  await refresh();
  finish({ items: topics });
  await old;
  expect(apply).toHaveBeenCalledExactlyOnceWith([updated]);
});

it("renames by stable ID as user-ui, preserves topic details and rejects stale writes", async () => {
  const kernel = await startTestKernel();
  try {
    const ui = await connectTestClient(kernel.running.endpoint, TOKEN_UI);
    try {
      const { topic } = structuredContent<{ topic: typeof topics[number] }>(await ui.invoke({
        name: "research_create_topic", arguments: {
          title: "旧标题", workspaceRoot: kernel.workspaceA, goal: "保留目标",
          preferences: { language: "zh-CN" }, idempotencyKey: "rename-topic-test",
        },
      }));
      const rename = (title: string) => ui.invoke({
        name: "research_update_topic", arguments: { topicId: topic.id, expectedVersion: topic.version, patch: { title } },
      });
      expect(structuredContent(await rename("  新标题  "))).toMatchObject({
        topic: { id: topic.id, title: "新标题", version: topic.version + 1,
          workspaceRoot: topic.workspaceRoot, goal: topic.goal, preferences: { language: "zh-CN" } },
      });
      expect((await rename("覆盖")).structuredContent).toMatchObject({ error: { code: "TOPIC_VERSION_CONFLICT" } });
      const { items } = structuredContent<{ items: typeof topics }>(await ui.invoke({
        name: "research_list_topics", arguments: { status: "active" },
      }));
      const library = { ...parseTopicLibrary(null), categories: [{ id: "work", name: "论文", topicIds: [topic.id] }] };
      const index = buildTopicIndex(items, library, [topic.id]);
      expect(searchTopics(index, "新标题")).toMatchObject([{ topic: { id: topic.id }, category: { id: "work" } }]);
      expect(searchTopics(index, "旧标题")).toEqual([]);
    } finally {
      await ui.close();
    }
  } finally {
    await kernel.close();
  }
});

it("coalesces polls, honors explicit re-entry and discards older results", async () => {
  let resolve!: (page: { items: typeof topics }) => void;
  const slow = new Promise<{ items: typeof topics }>(done => { resolve = done; });
  const read = vi.fn().mockReturnValueOnce(slow).mockResolvedValueOnce({ topics })
    .mockRejectedValueOnce(new Error("disconnected")).mockResolvedValueOnce({}).mockResolvedValueOnce({ items: [] });
  const apply = vi.fn();
  const refresh = createTopicRefresh(read, apply);
  const first = refresh(true);
  expect(refresh()).toBe(first);
  await refresh(true);
  expect(read).toHaveBeenCalledTimes(2);
  resolve({ items: [] });
  await first;
  await refresh();
  await refresh();
  expect(apply).toHaveBeenCalledOnce();
  expect(apply).toHaveBeenCalledWith(topics);
  await refresh();
  expect(apply).toHaveBeenLastCalledWith([]);
});
