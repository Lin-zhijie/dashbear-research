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
    { sessionId: "other" }, { topicId: "other" }, { generation: 2 }, { profileId: "profile" },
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
  const listener = vi.fn();
  const stop = watchModelSettings(listener);
  const next = readModels(scope, "codex", async () => options("late"), true);
  invalidateModels();
  stop();
  await next;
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
  expect(cachedModels(scope, "codex", true)).toBeUndefined();
});

it("跨会话和切参数时通过线路快照实现瞬时预览，失效时一并清空", async () => {
  await readModels(scope, "codex", async () => options("fast-model"));
  expect(recentModels("codex")?.models[0]?.id).toBe("fast-model");
  expect(recentModels("claude")).toBeUndefined();
  invalidateModels();
  expect(recentModels("codex")).toBeUndefined();
});

it("模型调用策略支持直选内置模型供应商并与官方模型清晰区分（无控制字符编码）", async () => {
  const {
    buildCustomProviderSources,
    decodeModelChoice,
    decodeSourceChoice,
    encodeModelChoice,
    encodeSourceChoice,
  } = await import("../desktop/renderer-src/views/ModelPolicyPanel.js");

  const sources = buildCustomProviderSources([
    {
      id: "2d4e091b-4a37-454a-a3ff-15e218243678",
      name: "MiniMax - CYJ",
      urls: { codex: "https://api.minimaxi.com/v1", claude: "https://api.minimaxi.com/anthropic" },
      models: ["DeepSeek-Flash", "MiniMax-M4"],
    },
    {
      id: "2d566029-ff6e-4517-8ea2-e2a4e74f59f6",
      name: "MiniMax（国内）",
      urls: { claude: "https://api.minimaxi.com/anthropic" },
      models: ["MiniMax-M4"],
    },
  ]);
  expect(sources).toHaveLength(3);
  expect(sources.map((s) => `${s.provider}:${s.profileName}`)).toEqual([
    "codex:MiniMax - CYJ",
    "claude:MiniMax - CYJ",
    "claude:MiniMax（国内）",
  ]);

  const customSrcVal = encodeSourceChoice("codex", "2d4e091b-4a37-454a-a3ff-15e218243678");
  expect(customSrcVal).not.toContain("\0");
  expect(decodeSourceChoice(customSrcVal)).toEqual({
    provider: "codex",
    profileId: "2d4e091b-4a37-454a-a3ff-15e218243678",
  });
  expect(decodeSourceChoice(encodeSourceChoice("agy"))).toEqual({ provider: "agy" });

  const customModelVal = encodeModelChoice("2d4e091b-4a37-454a-a3ff-15e218243678", "MiniMax-M4");
  const officialModelVal = encodeModelChoice(undefined, "volcengine/deepseek-v4-1-flash:1m");
  expect(customModelVal).not.toContain("\0");
  expect(officialModelVal).not.toContain("\0");
  expect(decodeModelChoice(customModelVal)).toEqual({
    profileId: "2d4e091b-4a37-454a-a3ff-15e218243678",
    model: "MiniMax-M4",
  });
  expect(decodeModelChoice(officialModelVal)).toEqual({
    model: "volcengine/deepseek-v4-1-flash:1m",
  });
});

it("删除内置供应商后自动清理策略、角色默认、兜底与助手默认中的残留项，不退化为官方线路", async () => {
  const { createRequire } = await import("node:module");
  const { mkdtempSync, rmSync, readFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const require = createRequire(import.meta.url);
  const modelPolicy = require("../desktop/lib/chat/model-policy.cjs");

  const keptId = "2d4e091b-4a37-454a-a3ff-15e218243678";
  const deletedId = "2d566029-ff6e-4517-8ea2-e2a4e74f59f6";
  const dir = mkdtempSync(join(tmpdir(), "dashbear-policy-prune-"));
  try {
    await modelPolicy.writePolicy(dir, {
      routing: {
        enabled: true,
        instructions: "",
        rules: [
          { id: "r-official", enabled: true, provider: "claude", model: "claude-opus-5-5", tendency: "官方主力" },
          { id: "r-kept", enabled: true, provider: "codex", profileId: keptId, model: "DeepSeek-Flash", effort: "high", tendency: "保留的内置" },
          { id: "r-deleted", enabled: true, provider: "claude", profileId: deletedId, model: "DeepSeek-Flash", effort: "high", tendency: "将被删除" },
        ],
      },
      agentDefaults: {
        claude: { profileId: deletedId, model: "DeepSeek-Flash", effort: "high", effortByModel: { "claude-opus-5-5": "max" } },
        codex: { profileId: keptId, model: "DeepSeek-Flash" },
      },
      rolePolicies: {
        literature: { provider: "claude", profileId: deletedId, model: "DeepSeek-Flash" },
        general: { provider: "codex", profileId: keptId, model: "DeepSeek-Flash" },
      },
      fallback: {
        mode: "prompt",
        order: [
          { provider: "claude", profileId: deletedId, model: "DeepSeek-Flash" },
          { provider: "codex", model: "gpt-6.3-astra" },
        ],
      },
    });

    const validProfiles = [{ id: keptId, name: "MiniMax - CYJ", urls: { codex: "https://api.minimaxi.com/v1" }, models: ["DeepSeek-Flash"] }];
    const { changed, policy } = await modelPolicy.prunePolicyFile(dir, validProfiles);
    expect(changed).toBe(true);
    expect(policy.routing.rules.map((r: any) => r.id)).toEqual(["r-official", "r-kept"]);
    expect(policy.rolePolicies.literature).toBeUndefined();
    expect(policy.rolePolicies.general?.profileId).toBe(keptId);
    expect(policy.fallback.order).toHaveLength(1);
    expect(policy.fallback.order[0]?.provider).toBe("codex");
    expect(policy.agentDefaults.claude?.profileId).toBeUndefined();
    expect(policy.agentDefaults.claude?.model).toBeUndefined();
    expect(policy.agentDefaults.claude?.effortByModel).toEqual({ "claude-opus-5-5": "max" });
    expect(policy.agentDefaults.codex?.profileId).toBe(keptId);

    // 确认已持久化到磁盘
    const persisted = JSON.parse(readFileSync(join(dir, "model-policy.json"), "utf8"));
    expect(persisted.routing.rules.map((r: any) => r.id)).toEqual(["r-official", "r-kept"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
