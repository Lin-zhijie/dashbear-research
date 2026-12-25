import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { RpcAdapter, acpOptions } = require("../desktop/lib/chat/rpc-adapter.cjs");
const { permissionsFor } = require("../desktop/lib/chat/codex-permissions.cjs");
const { providers, rpcErrorDetail } = require("../desktop/lib/chat/transport.cjs");
const modelPolicy = require("../desktop/lib/chat/model-policy.cjs");
const { Host } = require("../desktop/lib/chat/host.cjs");

const temps: string[] = [];
const hosts: any[] = [];
afterEach(async () => {
  for (const h of hosts.splice(0)) await h.close();
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("通用思考强度、全端权限、MiniMax CLI 与多条队列引导", () => {
  it("acpOptions 正确解析 Antigravity (agy) 的 thought_level 与每模型家族强度", () => {
    const parsed = acpOptions(
      {
        configOptions: [
          {
            id: "model",
            category: "model",
            currentValue: "gemini-4-neon",
            options: [
              { value: "gemini-4-neon", name: "Gemini Neon" },
              { value: "gemini-4-carbon", name: "Gemini Carbon" },
              { value: "gemini-pro-orchestrator-neon", name: "Orchestrator (Neon)" },
            ],
          },
          {
            id: "thought_level",
            category: "thought_level",
            currentValue: "high",
            options: [
              { value: "low", name: "Low" },
              { value: "medium", name: "Medium" },
              { value: "high", name: "High" },
              { value: "xhigh", name: "Extra" },
            ],
          },
          {
            id: "mode",
            category: "mode",
            currentValue: "default",
            options: [
              { value: "default", name: "Default" },
              { value: "auto", name: "Auto" },
              { value: "plan", name: "Plan" },
            ],
          },
        ],
        models: {
          currentModelId: "gemini-4-neon-high",
          availableModels: [
            { modelId: "gemini-4-neon-low", name: "Gemini Neon (Low)" },
            { modelId: "gemini-4-neon-medium", name: "Gemini Neon (Medium)" },
            { modelId: "gemini-4-neon-high", name: "Gemini Neon (High)" },
            { modelId: "gemini-4-neon-xhigh", name: "Gemini Neon (XHigh)" },
            { modelId: "gemini-4-carbon-low", name: "Gemini Carbon (Low)" },
            { modelId: "gemini-4-carbon-medium", name: "Gemini Carbon (Medium)" },
            { modelId: "gemini-4-carbon-high", name: "Gemini Carbon (High)" },
            { modelId: "gemini-pro-orchestrator-neon", name: "Orchestrator (Neon)" },
          ],
        },
      },
      "agy",
    );
    expect(parsed.effort?.id).toBe("thought_level");
    expect(parsed.models.find((m: any) => m.id === "gemini-4-neon")?.efforts).toEqual([
      "low",
      "medium",
      "high",
      "xhigh",
    ]);
    expect(parsed.models.find((m: any) => m.id === "gemini-4-carbon")?.efforts).toEqual([
      "low",
      "medium",
      "high",
    ]);
    expect(parsed.models.find((m: any) => m.id === "gemini-pro-orchestrator-neon")?.efforts).toEqual([]);
  });

  it("acpOptions 正确解析 MiniMax Code (mcode) 的 thinkingEffort、_meta 强度与 permissionMode", () => {
    expect(providers).toContain("mcode");
    expect(permissionsFor("mcode")).toEqual(["default", "autoReview", "fullAccess"]);
    expect(permissionsFor("agy")).toEqual(["default", "autoReview", "fullAccess"]);
    expect(permissionsFor("claude")).toEqual(["default", "autoReview", "fullAccess"]);
    expect(permissionsFor("opencode")).toEqual(["default", "fullAccess"]);

    const parsed = acpOptions(
      {
        modes: {
          currentModeId: "default",
          availableModes: [{ id: "default" }, { id: "plan" }],
        },
        configOptions: [
          {
            id: "permissionMode",
            category: "_permission",
            currentValue: "default",
            options: [
              { value: "default", name: "Ask" },
              { value: "auto", name: "Auto" },
              { value: "bypassPermissions", name: "Full access" },
            ],
          },
          {
            id: "model",
            category: "model",
            currentValue: "minimax/MiniMax-M4",
            options: [
              {
                value: "minimax/MiniMax-M4",
                name: "M4",
                _meta: {
                  "minimax-code/model": {
                    thinking: { effortOptions: ["low", "medium", "high", "xhigh", "max", "default"] },
                  },
                },
              },
            ],
          },
          {
            id: "thinkingEffort",
            category: "thought_level",
            currentValue: "high",
            options: [
              { value: "low", name: "Low" },
              { value: "high", name: "High" },
            ],
          },
        ],
      },
      "mcode",
    );
    expect(parsed.permission?.id).toBe("permissionMode");
    expect(parsed.effort?.id).toBe("thinkingEffort");
    expect(parsed.hasLegacyModes).toBe(true);
    expect(parsed.models[0].efforts).toEqual(["low", "medium", "high", "xhigh", "max"]);
  });

  it("ACP 完全访问模式自动批准工具权限请求，仍保留交互式提问", async () => {
    const asked: any[] = [];
    const adapter = new RpcAdapter(
      { provider: "agy", permission: "fullAccess", cwd: tmpdir() },
      tmpdir(),
      () => {},
      async (req: any) => {
        asked.push(req);
        return { optionId: req.options[0].id };
      },
    );
    const auto = await adapter.request(
      "session/request_permission",
      {
        toolCall: { toolCallId: "mcp_1", title: "MCP Tool research_list_runs" },
        options: [
          { optionId: "allow_once", name: "Allow", kind: "allow_once" },
          { optionId: "reject_once", name: "Deny", kind: "reject_once" },
        ],
      },
      1,
    );
    expect(auto).toEqual({ outcome: { outcome: "selected", optionId: "allow_once" } });
    expect(asked).toHaveLength(0);

    const question = await adapter.request(
      "session/request_permission",
      {
        toolCall: { toolCallId: "interaction_1", title: "请选择方案" },
        options: [{ optionId: "opt_a", name: "方案 A", kind: "allow_once" }],
      },
      2,
    );
    expect(question).toEqual({ outcome: { outcome: "selected", optionId: "opt_a" } });
    expect(asked).toHaveLength(1);
  });

  it("结构化模型调用偏好规则卡与 runningSendMode 校验及增量编译正确", () => {
    const profId = "11111111-1111-4111-8111-111111111111";
    const clean = modelPolicy.sanitizePolicy({
      dispatch: { runningSendMode: "steer" },
      routing: {
        enabled: true,
        rules: [
          {
            id: "r1",
            enabled: true,
            provider: "mcode",
            model: "minimax/MiniMax-M4",
            effort: "high",
            tendency: "常规编码与批量整理优先使用",
          },
          {
            id: "r2",
            enabled: true,
            provider: "codex",
            profileId: profId,
            model: "deepseek-flash",
            tendency: "轻量检索与复核使用",
          },
          {
            id: "r3",
            enabled: false,
            provider: "agy",
            model: "gemini-4-neon",
            tendency: "已停用规则不应注入",
          },
        ],
      },
    });
    expect(clean.dispatch.runningSendMode).toBe("steer");
    expect(clean.routing.rules).toHaveLength(3);
    const ctx = modelPolicy.buildRoutingContext({
      policy: clean,
      providerStatuses: [
        { provider: "mcode", available: true },
        { provider: "codex", available: true },
      ],
      profiles: [{ id: profId, name: "DeepSeek", urls: { codex: "https://api.deepseek.com" }, models: ["deepseek-flash"] }],
    });
    expect(ctx.text).toContain("MiniMax Code / minimax/MiniMax-M4");
    expect(ctx.text).toContain("常规编码与批量整理优先使用");
    expect(ctx.text).toContain(`profileId="${profId}"`);
    expect(ctx.text).not.toContain("已停用规则不应注入");
  });

  it("非 Codex 客户端支持从多条待发队列中任选一条立即引导发送，保留其余排队消息", async () => {
    const dir = mkdtempSync(join(tmpdir(), "db-steer-"));
    temps.push(dir);
    const sent: string[] = [];
    let releaseFirst!: () => void;
    let firstTurn = true;
    const host = new Host(dir, () => {}, () => ({
      catalog: { models: [{ id: "gemini-4-neon", label: "Gemini Neon", efforts: ["low", "high"] }], commands: [] },
      canSteer: () => false,
      async prepare() {},
      async send(text: string) {
        sent.push(text);
        if (firstTurn) {
          firstTurn = false;
          await new Promise<void>((resolve) => {
            releaseFirst = resolve;
          });
        }
      },
      async cancel() {
        releaseFirst?.();
      },
      async close() {
        releaseFirst?.();
      },
      async discover() {
        return this.catalog;
      },
    }));
    hosts.push(host);
    const listed = await host.call("listBotSessions", { topicId: "t1" }, dir);
    const scope = { topicId: "t1", sessionId: listed.bot.homeChatId };
    await host.call("setOption", { ...scope, provider: "agy" }, dir);
    await host.call("sendMessage", { ...scope, text: "第一轮任务", clientOperationId: randomUUID() }, dir);

    const s1 = await host.call("getSnapshot", scope, dir);
    const q1 = await host.call(
      "queueMessage",
      { ...scope, action: "add", text: "排队一", turnId: s1.session.activeTurnId, version: 0, clientOperationId: randomUUID() },
      dir,
    );
    const s2 = await host.call("getSnapshot", scope, dir);
    const q2 = await host.call(
      "queueMessage",
      {
        ...scope,
        action: "add",
        text: "排队二（插队引导）",
        turnId: s2.session.activeTurnId,
        version: s2.draft.outbox.version,
        clientOperationId: randomUUID(),
      },
      dir,
    );
    const s3 = await host.call("getSnapshot", scope, dir);
    await host.call(
      "queueMessage",
      {
        ...scope,
        action: "add",
        text: "排队三",
        turnId: s3.session.activeTurnId,
        version: s3.draft.outbox.version,
        clientOperationId: randomUUID(),
      },
      dir,
    );

    const s4 = await host.call("getSnapshot", scope, dir);
    expect(s4.draft.outbox.items.map((i: any) => i.text)).toEqual(["排队一", "排队二（插队引导）", "排队三"]);

    // 从 3 条队列中直接选中第 2 条立即引导发出
    await host.call(
      "steerMessage",
      {
        ...scope,
        id: q2.queuedId,
        turnId: s4.session.activeTurnId,
        version: s4.draft.outbox.version,
        clientOperationId: randomUUID(),
        fallbackInterrupt: true,
      },
      dir,
    );
    expect(sent.some((t) => t.includes("排队二（插队引导）"))).toBe(true);
    expect(q1.queuedId).toBeTruthy();
    const after = await host.call("getSnapshot", scope, dir);
    const remaining = (after.draft.outbox?.items || []).map((i: any) => i.text);
    // 第 2 条已被立即发出，其余队列（排队一 / 排队三）未丢失
    expect(remaining).not.toContain("排队二（插队引导）");
  });

  it("rpcErrorDetail 正确提取 error.data 与脱敏后的 stderr 诊断信息", () => {
    expect(
      rpcErrorDetail({ message: "Internal error", data: { details: "ABI mismatch token=secret123" } }, ""),
    ).toBe("Internal error: ABI mismatch token=***");
    expect(
      rpcErrorDetail(
        { message: "Internal error" },
        "warn: booting\nError: better-sqlite3 compiled for NODE_MODULE_VERSION 137 sk-abcdef",
      ),
    ).toBe("Internal error (Error: better-sqlite3 compiled for NODE_MODULE_VERSION 137 sk-***)");
    expect(rpcErrorDetail({ message: "Session not found" }, "irrelevant stderr")).toBe("Session not found");
  });
});
