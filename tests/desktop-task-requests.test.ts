import { describe, expect, it, vi } from "vitest";
import { listKey, parseRunOrder, runTime, readOnVisit, remember, TaskRequests } from "../desktop/renderer-src/task-requests.js";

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

  it("失败后可重新读取，缓存区分收藏、排序和含分隔符的检索词并限制容量", async () => {
    const pool = new TaskRequests();
    await expect(pool.read("a", async () => { throw Error("offline"); })).rejects.toThrow("offline");
    expect(await pool.read("a", async () => 1)).toBe(1);
    const key = listKey({sortBy:"activity", direction:"desc"}, "", " a::b ", false);
    expect(key).toBe(listKey({sortBy:"activity", direction:"desc"}, "", "a::b", false));
    expect(key).not.toBe(listKey({sortBy:"activity", direction:"desc"}, "", "a::b", true));
    expect(key).not.toBe(listKey({sortBy:"created", direction:"desc"}, "", "a::b", false));
    expect(key).not.toBe(listKey({sortBy:"activity", direction:"asc"}, "", "a::b", false));
    const cache = new Map<string, number>();
    for (const k of ["a", "b", "a", "c"]) remember(cache, k, 1, 2);
    expect([...cache.keys()]).toEqual(["a", "c"]);
  });
});

it("任务排序兼容未设置和失效偏好，行尾时间不伪造缺失数据", () => {
  expect(parseRunOrder(null)).toEqual({sortBy:"activity",direction:"desc"});
  expect(parseRunOrder("created:asc")).toEqual({sortBy:"created",direction:"asc"});
  expect(parseRunOrder("old:stale")).toEqual({sortBy:"activity",direction:"desc"});
  expect(runTime(undefined)).toBe("时间未知");
  expect(runTime("invalid")).toBe("时间未知");
  expect(runTime("1970-01-01T00:00:00.000Z")).toBe("时间未知");
});

it("首次进入任务页仅呈现完整列表，大小两种布局都能切换排序", async () => {
  const {createElement} = await import("react");
  const {renderToStaticMarkup} = await import("react-dom/server");
  const {TasksView} = await import("../desktop/renderer-src/views/TasksView.js");
  const html = renderToStaticMarkup(createElement(TasksView, {
    visible:true, topic:{id:"top_test",workspaceRoot:"D:/topic"} as any,
    focusRunId:null, refreshToken:0, onAskBot:vi.fn(), onToast:vi.fn(), onFocusConsumed:vi.fn()
  }));
  expect(html).toContain("db-task-parent");
  expect(html).not.toMatch(/data-queue-tab|task-detail-pane|归档|挂起|常驻/);
  expect(html).toContain("任务排序");
  for (const sort of ["created:asc","created:desc","activity:asc","activity:desc"]) expect(html).toContain(sort);
});

it("会话运行时保护整轮使用过的目录，空闲历史关联不再续租", async () => {
  const {createRequire} = await import("node:module");
  const {protectSessionRuns} = createRequire(import.meta.url)("../desktop/lib/chat/run-protection.cjs");
  const protect = vi.fn(async () => ({}));
  vi.useFakeTimers();
  const leases = protectSessionRuns(protect);
  try {
    const base = {sessionId:"s", status:"replying", runIds:["run_a"]};
    leases.track(base);
    leases.track({...base, status:"needs_you", runIds:["run_b"]});
    leases.track({...base, runIds:[]});
    expect(protect).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(30000);
    expect(protect).toHaveBeenLastCalledWith(["run_a", "run_b"]);
    leases.track({...base, status:"idle"});
    vi.advanceTimersByTime(90000);
    expect(protect).toHaveBeenCalledTimes(3);
    leases.track({...base, runIds:["run_c"]});
    expect(protect).toHaveBeenLastCalledWith(["run_c"]);
    leases.reset();
    vi.advanceTimersByTime(30000);
    expect(protect).toHaveBeenCalledTimes(4);
  } finally { leases.close(); vi.useRealTimers(); }
});
