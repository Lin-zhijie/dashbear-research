import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const {
  parseCodexRateLimits,
  parseClaudeUsageResponse,
  parseAntigravityUsageJson,
  parseMiniMaxRemainsResponse,
  parseDeepSeekBalance,
  parseOpenCodeGoUsage,
} = require("../desktop/lib/agent-usage.cjs");

describe("agent-usage parsers", () => {
  it("parses Codex rateLimits windows, planType, and credits", () => {
    const parsed = parseCodexRateLimits({
      planType: "plus",
      primary: { usedPercent: 34, windowDurationMins: 300, resetsAt: 1798128000 },
      secondary: { usedPercent: 12, windowDurationMins: 10080, resetsAt: 1798600000 },
      credits: { hasCredits: true, unlimited: false, balance: "15.50" },
    });
    expect(parsed.planType).toBe("plus");
    expect(parsed.windows).toHaveLength(2);
    expect(parsed.windows[0]).toMatchObject({
      name: "5 小时",
      usedPercent: 34,
      remainingPercent: 66,
      resetsAt: 1798128000 * 1000,
    });
    expect(parsed.windows[1].name).toBe("每周");
    expect(parsed.balance).toEqual({ kind: "credits", amount: 15.5, label: "Credits 15.50" });
  });

  it("parses Claude OAuth usage response and extra usage", () => {
    const parsed = parseClaudeUsageResponse(
      {
        five_hour: { utilization: 25, resets_at: "2026-12-24T15:00:00Z" },
        seven_day: { utilization: 48, resets_at: "2026-12-30T00:00:00Z" },
        extra_usage: { is_enabled: true, currency: "usd", used_credits: 320, monthly_limit: 5000, utilization: 6.4 },
      },
      "max_20x",
    );
    expect(parsed.planType).toBe("max_20x");
    expect(parsed.windows.map((w: any) => w.usedPercent)).toEqual([25, 48]);
    expect(parsed.extra).toMatchObject({
      currencyCode: "USD",
      used: 3.2,
      limit: 50,
      usedPercent: 6,
    });
  });

  it("parses Antigravity agy usage JSON envelope cleanly and skips disabled buckets", () => {
    const stdout = JSON.stringify({
      status: "SUCCESS",
      command: {
        name: "usage",
        data: {
          groups: [
            {
              name: "Gemini Models",
              buckets: [
                {
                  id: "gemini-weekly",
                  name: "Weekly Limit Remaining",
                  window: "weekly",
                  remaining_fraction: 0.972,
                  reset_time: "2026-12-31T10:34:51Z",
                },
                {
                  id: "gemini-5h",
                  name: "Five Hour Limit Remaining",
                  window: "5h",
                  remaining_fraction: 0.931,
                  reset_time: "2026-12-24T15:34:51Z",
                },
                {
                  id: "disabled-pool",
                  window: "weekly",
                  remaining_fraction: 1,
                  disabled: true,
                },
              ],
            },
          ],
        },
      },
    });
    const parsed = parseAntigravityUsageJson(stdout);
    expect(parsed.windows).toHaveLength(2);
    expect(parsed.windows[0]).toMatchObject({
      id: "gemini-weekly",
      group: "Gemini Models",
      name: "每周",
      usedPercent: 3,
      remainingPercent: 97,
    });
    expect(parsed.windows[1]).toMatchObject({
      id: "gemini-5h",
      name: "5 小时",
      usedPercent: 7,
      remainingPercent: 93,
    });
  });

  it("parses DeepSeek prepaid balance and orders USD before CNY", () => {
    const parsed = parseDeepSeekBalance({
      is_available: true,
      balance_infos: [
        { currency: "CNY", total_balance: "50.00", granted_balance: "10.00", topped_up_balance: "40.00" },
        { currency: "USD", total_balance: "12.34", granted_balance: "0.00", topped_up_balance: "12.34" },
      ],
    });
    expect(parsed.available).toBe(true);
    expect(parsed.balances.map((b: any) => b.currencyCode)).toEqual(["USD", "CNY"]);
    expect(parsed.balances[0].total).toBe(12.34);
  });

  it("parses MiniMax coding_plan remains response and handles code 1004", () => {
    const ok = parseMiniMaxRemainsResponse({
      base_resp: { status_code: 0, status_msg: "success" },
      model_remains: [
        {
          model_name: "general",
          current_interval_remaining_percent: 100,
          end_time: 1798135981763,
          current_weekly_remaining_percent: 99,
          weekly_end_time: 1798698783190,
        },
      ],
    });
    expect(ok.planType).toBe("Coding Plan");
    expect(ok.windows.map((w: any) => w.remainingPercent)).toEqual([100, 99]);
    expect(ok.windows.map((w: any) => w.usedPercent)).toEqual([0, 1]);

    const expired = parseMiniMaxRemainsResponse({
      base_resp: { status_code: 1004, status_msg: "cookie is missing" },
    });
    expect(expired.error).toContain("失效");
  });

  it("parses OpenCode Go usage payload", () => {
    const parsed = parseOpenCodeGoUsage({
      rolling: { utilization: 0.4, resets_at: "2026-12-24T18:00:00Z" },
      weekly: { used_percentage: 22, resets_at: "2026-12-30T00:00:00Z" },
    });
    expect(parsed.windows).toHaveLength(2);
    expect(parsed.windows[0].usedPercent).toBe(40);
    expect(parsed.windows[1].usedPercent).toBe(22);
  });
});

describe("agent-usage status & overall dot aggregation", () => {
  it("evaluates multi-group pools independently so Antigravity does not show 已耗尽 when Gemini still has quota", async () => {
    const { evaluateUsageItem, computeOverallUsageDot } = await import(
      "../desktop/renderer-src/views/AgentUsageWidget.js"
    );

    const codexOk = {
      provider: "codex" as const,
      name: "Codex",
      installed: true,
      status: "ok" as const,
      windows: [{ id: "primary", name: "每周", usedPercent: 6, remainingPercent: 94 }],
    };
    const agyPartial = {
      provider: "agy" as const,
      name: "Antigravity",
      installed: true,
      status: "ok" as const,
      windows: [
        { id: "g1", group: "Gemini Models", name: "每周", usedPercent: 1, remainingPercent: 99 },
        { id: "g2", group: "Gemini Models", name: "5 小时", usedPercent: 4, remainingPercent: 96 },
        { id: "c1", group: "Claude and GPT models", name: "每周", usedPercent: 100, remainingPercent: 0 },
      ],
    };
    const mcodeLow = {
      provider: "mcode" as const,
      name: "MiniMax Code",
      installed: true,
      status: "ok" as const,
      windows: [
        { id: "h5", name: "5 小时", usedPercent: 0, remainingPercent: 100 },
        { id: "w7", name: "每周", usedPercent: 91, remainingPercent: 9 },
      ],
    };
    const claudeUnavailable = {
      provider: "claude" as const,
      name: "Claude Code",
      installed: true,
      status: "unavailable" as const,
      windows: [],
    };

    expect(evaluateUsageItem(codexOk)).toEqual({ health: "ok", text: "正常", bestUsed: 6 });
    expect(evaluateUsageItem(agyPartial)).toEqual({ health: "warn", text: "部分耗尽", bestUsed: 4 });
    expect(evaluateUsageItem(mcodeLow)).toEqual({ health: "danger", text: "告急", bestUsed: 91 });
    expect(evaluateUsageItem(claudeUnavailable)).toEqual({ health: "muted", text: "未获取", bestUsed: null });

    // 主力 Codex 与 Gemini 仍有充足额度时，底栏测量按钮保持绿色，不误报红点
    expect(computeOverallUsageDot([codexOk, claudeUnavailable, agyPartial, mcodeLow])).toBe("ok");

    // 仅当所有独立模型池都耗尽时，Antigravity 才标为「已耗尽」
    const agyAllEmpty = {
      ...agyPartial,
      windows: [
        { id: "g1", group: "Gemini Models", name: "每周", usedPercent: 100, remainingPercent: 0 },
        { id: "c1", group: "Claude and GPT models", name: "每周", usedPercent: 100, remainingPercent: 0 },
      ],
    };
    expect(evaluateUsageItem(agyAllEmpty)).toEqual({ health: "danger", text: "已耗尽", bestUsed: 100 });

    // 当所有在线有窗口配额的账号都偏高（≥70%）时显示黄点
    const codexWarn = {
      ...codexOk,
      windows: [{ id: "primary", name: "每周", usedPercent: 78, remainingPercent: 22 }],
    };
    expect(computeOverallUsageDot([codexWarn, agyAllEmpty, mcodeLow])).toBe("warn");

    // 仅当所有在线有窗口配额的账号都告急/耗尽（≥90%）时才亮红点
    expect(computeOverallUsageDot([agyAllEmpty, mcodeLow])).toBe("danger");
  });

  it("keeps topbar usage popover outside window drag region so mouse wheel scrolls", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const usageCss = fs.readFileSync(
      path.resolve("desktop/renderer-src/views/agent-usage.css"),
      "utf8",
    );
    const shellCss = fs.readFileSync(
      path.resolve("desktop/renderer-src/shell.css"),
      "utf8",
    );
    expect(usageCss).toMatch(/\.db-usage-popover\s*\{[^}]*-webkit-app-region:\s*no-drag;/s);
    expect(usageCss).toMatch(/\.db-usage-list\s*\{[^}]*overscroll-behavior:\s*contain;/s);
    expect(shellCss).toMatch(/\.db-topbar\s+\[role="dialog"\][\s\S]*?-webkit-app-region:\s*no-drag;/);
  });
});
