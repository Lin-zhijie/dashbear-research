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
