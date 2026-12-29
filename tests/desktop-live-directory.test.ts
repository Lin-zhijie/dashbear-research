import { afterEach, expect, it, vi } from "vitest";
import { followDirectory } from "../desktop/renderer-src/views/live-directory.js";

const request = { topicId: "t", relativePath: "." };
afterEach(() => { vi.useRealTimers(); });

it("监听建立后读目录，读取期间的连续变化只补查一次，离开后不接收迟到的结果", async () => {
  let change!: () => void;
  const stop = vi.fn();
  const publish = vi.fn();
  const pending: Array<(value: string) => void> = [];
  const read = vi.fn(() => new Promise<string>(resolve => pending.push(resolve)));
  const subscription = followDirectory({
    watchTopicDirectory: (_, onChange) => { change = onChange; return stop; },
  }, request, read, publish, vi.fn());
  change();
  change();
  change();
  expect(read).toHaveBeenCalledTimes(1);
  pending[0]!("旧快照");
  await Promise.resolve();
  expect(read).toHaveBeenCalledTimes(2);
  pending[1]!("新快照");
  await Promise.resolve();
  expect(publish).toHaveBeenLastCalledWith("新快照");
  change();
  subscription.dispose();
  pending[2]!("已离开的目录");
  await Promise.resolve();
  expect(publish).toHaveBeenLastCalledWith("新快照");
  expect(stop).toHaveBeenCalledOnce();
});

it("旧版宿主没有监听，或监听失败时仍可跟随变化，收起后停止轮询", async () => {
  vi.useFakeTimers();
  for (const watchTopicDirectory of [undefined, vi.fn(() => () => {})]) {
    const read = vi.fn(async () => ["01-qa.md"]);
    const subscription = followDirectory({ watchTopicDirectory }, request, read, vi.fn(), vi.fn());
    await vi.advanceTimersByTimeAsync(1300);
    expect(read).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(4000);
    expect(read).toHaveBeenCalledTimes(2);
    subscription.dispose();
    await vi.advanceTimersByTimeAsync(10000);
    expect(read).toHaveBeenCalledTimes(2);
  }
});

it("正常监听不轮询，收到故障后才启用后备刷新", async () => {
  vi.useFakeTimers();
  let fail!: () => void;
  const read = vi.fn(async () => []);
  const sub = followDirectory({
    watchTopicDirectory: (_, ready, error) => { fail = error; ready(); return () => {}; },
  }, request, read, vi.fn(), vi.fn());
  await vi.advanceTimersByTimeAsync(60000);
  expect(read).toHaveBeenCalledOnce();
  fail();
  await vi.advanceTimersByTimeAsync(4000);
  expect(read).toHaveBeenCalledTimes(3);
  sub.dispose();
  expect(vi.getTimerCount()).toBe(0);
});
