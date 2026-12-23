import { describe, expect, it, vi } from "vitest";
import { queueKey, readOnVisit, remember, TaskRequests } from "../desktop/renderer-src/task-requests.js";

describe("管理台任务浏览", () => {
  it("首读立即发出，反复经过已有内容只在最后停留的标签上核对", () => {
    vi.useFakeTimers();
    try {
      const read = vi.fn();
      readOnVisit(false, read);
      expect(read).toHaveBeenCalledTimes(1);
      for (let i = 0; i < 10; i++) {
        const stop = readOnVisit(true, read);
        vi.advanceTimersByTime(80);
        stop();
      }
      readOnVisit(true, read);
      expect(read).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(200);
      expect(read).toHaveBeenCalledTimes(2);
    } finally { vi.useRealTimers(); }
  });

  it("同一请求合并，刷新后迟到的响应不淘汰新的在途请求", async () => {
    const pool = new TaskRequests();
    let finish!: (value: number) => void;
    const start = vi.fn(() => new Promise<number>(resolve => { finish = resolve; }));
    const first = pool.read("report", start);
    const resolveFirst = finish;
    expect(pool.read("report", start)).toBe(first);
    pool.clear();
    const second = pool.read("report", start);
    resolveFirst(1);
    await first;
    expect(pool.read("report", start)).toBe(second);
    finish(2);
    expect(await second).toBe(2);
    expect(start).toHaveBeenCalledTimes(2);
  });

  it("失败后可重新读取，缓存区分收藏、队列和含分隔符的检索词并限制容量", async () => {
    const pool = new TaskRequests();
    await expect(pool.read("a", async () => { throw Error("offline"); })).rejects.toThrow("offline");
    expect(await pool.read("a", async () => 1)).toBe(1);
    const key = queueKey("active", "", " a::b ", false);
    expect(key).toBe(queueKey("active", "", "a::b", false));
    expect(key).not.toBe(queueKey("active", "", "a::b", true));
    expect(key).not.toBe(queueKey("archived", "", "a::b", false));
    const cache = new Map<string, number>();
    for (const k of ["a", "b", "a", "c"]) remember(cache, k, 1, 2);
    expect([...cache.keys()]).toEqual(["a", "c"]);
  });
});
