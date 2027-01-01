import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const { Host } = require("../desktop/lib/chat/host.cjs");
const transport = require("../desktop/lib/chat/transport.cjs");
const topicId = "existing-topic";
const request = { topicId, roleId: "core", parallel: true, provider: "agy", model: "chosen" };

function probe(provider: string) {
  let finish!: (available: boolean) => void;
  const result = new Promise(resolve => { finish = available => resolve({ provider, available }); });
  return { result, finish };
}

async function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "parallel-provider-"));
  const host = new Host(dir);
  clearTimeout(host.warmTimer);
  host.j.bot(topicId, dir, { provider: "agy" });
  await host.roles.ready;
  const agy = probe("agy");
  const other = probe("codex");
  const scan = vi.spyOn(transport, "scanProviders").mockImplementation(() =>
    new Map([["codex", other.result], ["agy", agy.result]]));
  return {
    host, agy, other, scan,
    create: (input = {}) => host.call("createSession", { ...request, ...input }, dir),
    close: async () => {
      other.finish(false);
      agy.finish(false);
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("副 Bot 只等所选助手，并发创建与完整目录共用同一轮检测", async () => {
  const { host, agy, other, scan, create, close } = await fixture();
  try {
    const first = create({ requestId: "first" });
    await setImmediate();
    expect(scan).toHaveBeenCalledOnce();
    const directory = host.call("listProviders");
    const second = create({ provider: "codex" });
    const fallback = create({ provider: undefined });
    const ordinary = create({ parallel: false, roleId: "general" });
    agy.finish(true);
    await setImmediate();
    expect(host.j.list(topicId).sessions.map((s: any) => s.role)).toEqual(["home", "parallel"]);
    expect(host.providersCache).toBeNull();
    const created = await first;
    expect(created).toMatchObject({ provider: "agy", model: "chosen" });
    expect((await create({ requestId: "first" })).sessionId).toBe(created.sessionId);
    expect(await create()).toMatchObject({ provider: "agy" });
    other.finish(true);
    expect(await second).toMatchObject({ provider: "codex" });
    expect(await ordinary).toMatchObject({ role: "subchat" });
    expect(await fallback).toMatchObject({ role: "parallel" });
    expect(await directory).toEqual([{ provider: "codex", available: true }, { provider: "agy", available: true }]);
    await create();
    expect(scan).toHaveBeenCalledOnce();
  } finally { await close(); }
});

it("刷新中的单项失败优先于旧缓存，不能创建或自动改用其他助手", async () => {
  const { host, agy, other, scan, create, close } = await fixture();
  try {
    host.providersCache = { items: [{ provider: "agy", available: true }], expires: Date.now() + 30_000 };
    const refresh = host.call("listProviders", { refresh: true });
    const failed = expect(create()).rejects.toThrow("所选 Agent 当前不可用");
    agy.finish(false);
    await failed;
    await expect(create({ provider: "unknown" })).rejects.toThrow("所选 Agent 当前不可用");
    other.finish(true);
    await refresh;
    await expect(create()).rejects.toThrow("所选 Agent 当前不可用");
    expect(host.j.list(topicId).sessions).toHaveLength(1);
    expect(scan).toHaveBeenCalledOnce();
  } finally { await close(); }
});

it("首次检测中允许提交明确选择的副 Bot，检测完无可用助手时禁用", async () => {
  vi.stubGlobal("window", { dashbear: { chat: {} } });
  const roles = await import("../desktop/renderer-src/views/RoleUI.js");
  const agents = await import("../desktop/renderer-src/views/localAgents.js");
  const { CreateChild } = await import("../desktop/renderer-src/views/sessions/RoleSessions.js");
  vi.spyOn(roles, "useRead").mockReturnValue({
    value: [{ id: "core", available: true }, { id: "general", available: true }],
    error: undefined, pending: null, replace: vi.fn(), reload: vi.fn(),
  });
  const state = { agents: [], ids: [], pending: true, failed: false };
  vi.spyOn(agents, "useLocalAgents").mockReturnValue(state);
  const render = (roleId: string) => renderToStaticMarkup(React.createElement(CreateChild, {
    bot: { provider: "agy" } as any, home: { topicId } as any, input: { roleId }, close: vi.fn(), created: vi.fn(),
  }));
  const disabled = /<button[^>]*data-testid="create-child-session"[^>]*disabled/;
  expect(render("core")).toContain("Antigravity");
  expect(render("core")).not.toMatch(disabled);
  expect(render("general")).toMatch(disabled);
  state.pending = false;
  expect(render("core")).toMatch(disabled);
});
