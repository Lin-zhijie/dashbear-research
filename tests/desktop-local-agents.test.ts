
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { detectLocalAgents } from "../desktop/renderer-src/views/localAgents.js";
import { invokeDesktopOperation } from "../src/protocol/operation-client.js";
import { startTestKernel, TOKEN_A, TOKEN_UI } from "./helpers.js";

const require = createRequire(import.meta.url);
const { Host } = require("../desktop/lib/chat/host.cjs");
const { resolveDispatchSelection, buildRoutingContext } = require("../desktop/lib/chat/model-policy.cjs");
const onlyClaude = [{ provider: "codex", available: false }, { provider: "claude", available: true }];

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("工作台只使用已发现的 CLI", () => {
  it("合并并发读取，过期结果不覆盖重新检测，失败时不沿用旧选项", async () => {
    let finish!: (rows: typeof onlyClaude) => void;
    const slow = new Promise<typeof onlyClaude>(resolve => { finish = resolve; });
    const listProviders = vi.fn().mockReturnValueOnce(slow).mockResolvedValueOnce(onlyClaude)
      .mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce([]);
    vi.stubGlobal("window", { dashbear: { chat: { listProviders } } });
    const before = detectLocalAgents();
    expect(detectLocalAgents()).toBe(before);
    const after = await detectLocalAgents(true);
    expect(after.ids).toEqual(["claude"]);
    finish([{ provider: "codex", available: true }]);
    expect((await before).ids).toEqual(["claude"]);
    expect(await detectLocalAgents()).toBe(after);
    expect(listProviders).toHaveBeenCalledTimes(2);
    expect(await detectLocalAgents(true)).toMatchObject({ failed: true, ids: [] });
    expect(await detectLocalAgents(true)).toMatchObject({ failed: false, ids: [] });
  });

  it("仅一个 CLI 时建课题、主聊天和派工均跳过缺失的旧默认值", async () => {
    const dir = mkdtempSync(join(tmpdir(), "dashbear-local-"));
    const host = new Host(dir);
    clearTimeout(host.warmTimer);
    host.listProvidersCached = vi.fn().mockResolvedValue(onlyClaude);
    host.policy = { rolePolicies: { core: { provider: "codex", model: "old" } } };
    try {
      const draft = await host.call("openTopicCreator", {}, dir);
      expect(draft.provider).toBe("claude");
      expect(draft.model).toBeUndefined();
      const records = await host.call("listBotSessions", { topicId: "sample" }, dir);
      expect(records.bot.provider).toBe("claude");
      expect(records.sessions[0].provider).toBe("claude");
      const selection = resolveDispatchSelection(host.policy, {
        topicBot: records.bot, roleId: "core", requested: { provider: "codex" }, availableProviders: new Set(["claude"]),
      });
      expect(selection.route).toEqual({ provider: "claude" });
      host.listProvidersCached.mockResolvedValue([]);
      await expect(host.call("openTopicCreator", {}, dir)).rejects.toThrow("未发现本机 CLI");
      await expect(host.call("listBotSessions", { topicId: "empty" }, dir)).rejects.toThrow("未发现本机 CLI");
      expect(await host.call("listBotSessions", { topicId: "empty", existingOnly: true }, dir)).toEqual({ bot: null, sessions: [] });
      // Existing history remains accessible; no model or new scan is needed.
      const saved = await host.call("listBotSessions", { topicId: "sample" }, dir);
      expect(saved.bot.homeChatId).toBe(records.bot.homeChatId);
      expect(host.listProvidersCached).toHaveBeenCalledTimes(4);
    } finally {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("零发现时不把缓存、失效角色与调度规则发给 Bot", () => {
    const policy = {
      rolePolicies: { fast: { provider: "codex", model: "old" } },
      routing: { enabled: true, rules: [{ id: "rule", provider: "codex", tendency: "old", enabled: true }] },
    };
    const context = buildRoutingContext({ policy, providerStatuses: [{ provider: "codex", available: false }],
      catalogsByProvider: { codex: [{ id: "old" }] } });
    expect(context.text).not.toMatch(/codex|old/i);
    expect(() => resolveDispatchSelection(policy, { availableProviders: new Set() })).toThrow("未发现本机 CLI");
  });
});

it("桌面查课题、准备 Run、读回与指导中心走本机操作，外部凭据不能冒充桌面", async () => {
  const kernel = await startTestKernel();
  try {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const endpoint = kernel.running.endpoint;
    const call = (name: string, input: Record<string, unknown>) =>
      invokeDesktopOperation(endpoint, TOKEN_UI, name, input) as Promise<any>;
    const { topic } = await call("research_create_topic", {
      title: "发现", goal: "验证工作台直连", workspaceRoot: kernel.workspaceA, idempotencyKey: "onboard-test",
    });
    expect((await call("research_get_topic", { topicId: topic.id })).topic.id).toBe(topic.id);
    const { run } = await call("research_create_run", {
      topicId: topic.id, runType: "explore", title: "验证", goal: "直达本机内核",
      idempotencyKey: "onboard-run", workspaceMode: "none",
    });
    expect((await call("research_get_run", { runId: run.id })).run.id).toBe(run.id);
    expect((await call("research_get_guidance", { category: "admin" })).mode).toBe("admin");
    await expect(invokeDesktopOperation(endpoint, TOKEN_A, "research_list_topics", {})).rejects.toThrow("仅管理台");
    expect(fetchSpy.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual([
      "/cli", "/desktop/operation", "/desktop/operation", "/desktop/operation", "/desktop/operation", "/desktop/operation",
    ]);
  } finally { await kernel.close(); }
});
