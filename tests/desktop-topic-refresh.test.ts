import { afterEach, expect, it, vi } from "vitest";
import { createTopicRefresh, watchAllTopics } from "../desktop/renderer-src/topic-refresh.js";

const topics = Array.from({ length: 100 }, (_, n) => ({
  id: String(n), title: "课题 " + n, goal: "", workspaceRoot: "/topics/" + n, status: "active", version: 1,
}));

afterEach(() => vi.useRealTimers());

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
