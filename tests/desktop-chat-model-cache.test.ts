import { afterEach, expect, it, vi } from "vitest";
import type { ChatOptions, ChatSession } from "../desktop/renderer-src/chat-types.js";
import {
  cachedModels, catalogScope, invalidateModels, readModels, recentModels, watchModelSettings,
} from "../desktop/renderer-src/views/sessions/modelCatalog.js";

const session: ChatSession = {
  topicId: "topic", sessionId: "session", title: "示例", provider: "codex", role: "home",
  generation: 1, archived: false, status: "idle", preview: "", unread: 0, updatedAt: 0, seq: 1,
};
const scope = catalogScope(session, "/demo");
function options(id: string): ChatOptions {
  return {
    provider: "codex", models: [{ id, label: id, efforts: [] }], permissions: ["default"],
    commands: [], workModes: ["plan"],
  };
}
function deferred() {
  let resolve!: (value: ChatOptions) => void;
  const promise = new Promise<ChatOptions>((done) => { resolve = done; });
  return { resolve, promise };
}
afterEach(() => {
  invalidateModels();
  vi.useRealTimers();
});

it("只在打开时请求，慢读取期间重开及随后切回 100 次共读取一次，仅保留模型展示数据", async () => {
  const first = deferred();
  const fetch = vi.fn(() => first.promise);
  expect(cachedModels(scope, "codex")).toBeUndefined();
  expect(fetch).not.toHaveBeenCalled();
  const requests = Array.from({ length: 10 }, () => readModels(scope, "codex", fetch));
  const result = options("first");
  first.resolve(result);
  await Promise.all(requests);
  for (let i = 0; i < 100; i++) {
    expect(cachedModels(scope, "codex")).toEqual({ models: result.models });
    await readModels(scope, "codex", fetch);
  }
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(cachedModels(scope, "claude")).toBeUndefined();
  for (const patch of [
    { sessionId: "other" }, { topicId: "other" }, { generation: 2 },
    { model: "other" }, { effort: "high" }, { provider: "claude" as const },
  ]) {
    expect(cachedModels(catalogScope({ ...session, ...patch }, "/demo"), "codex")).toBeUndefined();
  }
  expect(cachedModels(catalogScope(session, "/elsewhere"), "codex")).toBeUndefined();
});

it("强制刷新及本机配置写入后，迟到旧结果不能重新生效", async () => {
  const slow = deferred();
  const pending = readModels(scope, "codex", () => slow.promise);
  await readModels(scope, "codex", async () => options("fresh"), true);
  slow.resolve(options("old"));
  await pending;
  expect(cachedModels(scope, "codex")?.models[0]?.id).toBe("fresh");
  expect(recentModels("codex")?.models[0]?.id).toBe("fresh");
  const listener = vi.fn();
  const stop = watchModelSettings(listener);
  const next = readModels(scope, "codex", async () => options("late"), true);
  invalidateModels();
  stop();
  await next;
  expect(recentModels("codex")).toBeUndefined();
  expect(listener).toHaveBeenCalledOnce();
  expect(cachedModels(scope, "codex")).toBeUndefined();
});

it("请求异常、助手错位和带错误的空目录均可重试", async () => {
  await expect(readModels(scope, "codex", async () => { throw Error("offline"); })).rejects.toThrow("offline");
  await expect(readModels(scope, "claude", async () => options("bad"))).rejects.toThrow("助手已切换");
  await readModels(scope, "codex", async () => ({ ...options("bad"), models: [], error: "timeout" }));
  expect(cachedModels(scope, "codex")).toBeUndefined();
  await readModels(scope, "codex", async () => options("ok"));
  expect(cachedModels(scope, "codex")?.models[0]?.id).toBe("ok");
});

it("限制存活时间与总条数", async () => {
  vi.useFakeTimers();
  const fetch = vi.fn(async () => options("ok"));
  for (let i = 0; i < 33; i++) await readModels(scope + i, "codex", fetch);
  expect(cachedModels(scope + 0, "codex")).toBeUndefined();
  expect(cachedModels(scope + 32, "codex")).toBeDefined();
  vi.advanceTimersByTime(60_001);
  expect(cachedModels(scope + 32, "codex")).toBeUndefined();
  expect(cachedModels(scope + 32, "codex", true)).toBeDefined();
  await readModels(scope + 32, "codex", fetch);
  expect(fetch).toHaveBeenCalledTimes(34);
  vi.advanceTimersByTime(300_001);
  expect(cachedModels(scope + 32, "codex", true)).toBeUndefined();
});

it("打开时先展示同线路近期目录，慢请求期间仍能重开，刷新失败后丢弃旧项", async () => {
  vi.useFakeTimers();
  await readModels(scope, "codex", async () => options("last"));
  vi.advanceTimersByTime(60_001);
  const slow = deferred();
  const request = readModels(scope, "codex", () => slow.promise);
  expect(cachedModels(scope, "codex", true)?.models[0]?.id).toBe("last");
  slow.resolve({ ...options("partial"), error: "timeout" });
  await request;
  expect(recentModels("codex")).toBeUndefined();
  expect(cachedModels(scope, "codex", true)).toBeUndefined();
});

it("跨会话和切参数时通过线路快照实现瞬时预览，失效时一并清空", async () => {
  await readModels(scope, "codex", async () => options("fast-model"));
  expect(recentModels("codex")?.models[0]?.id).toBe("fast-model");
  expect(recentModels("claude")).toBeUndefined();
  invalidateModels();
  expect(recentModels("codex")).toBeUndefined();
});
