import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const {
  createTaskbarBadge,
  formatBadgeLabel,
  renderBadgePng,
} = require("../desktop/lib/taskbar-badge.cjs");

function makeSession(overrides: Record<string, unknown> = {}) {
  return {
    topicId: "top_a",
    sessionId: "ses_1",
    role: "home",
    status: "idle",
    unread: 0,
    pendingCount: 0,
    seq: 1,
    updatedAt: 1000,
    ...overrides,
  };
}

describe("desktop taskbar badge (Codex-style numeric overlay)", () => {
  it("formats counts into concise badge labels (1-99 and 99+)", () => {
    expect(formatBadgeLabel(0)).toBe("");
    expect(formatBadgeLabel(-3)).toBe("");
    expect(formatBadgeLabel(1)).toBe("1");
    expect(formatBadgeLabel(25)).toBe("25");
    expect(formatBadgeLabel(99)).toBe("99");
    expect(formatBadgeLabel(100)).toBe("99+");
    expect(formatBadgeLabel(250)).toBe("99+");
  });

  it("renders valid multi-size RGBA PNG buffers with distinct pixel output per label", () => {
    const png16 = renderBadgePng("1", 16);
    const png32a = renderBadgePng("25", 32);
    const png32b = renderBadgePng("99+", 32);

    for (const [buf, expectedSize] of [
      [png16, 16],
      [png32a, 32],
      [png32b, 32],
    ] as const) {
      expect(buf.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
      expect(buf.subarray(12, 16).toString("ascii")).toBe("IHDR");
      expect(buf.readUInt32BE(16)).toBe(expectedSize);
      expect(buf.readUInt32BE(20)).toBe(expectedSize);
    }
    expect(Buffer.compare(png32a, png32b)).not.toBe(0);
  });

  it("aggregates pending approvals, decisions, unread completed sessions, and home failures while excluding workers and dispatched subchats", () => {
    const overlayCalls: Array<{ icon: unknown; description: string }> = [];
    const badgeCounts: number[] = [];
    const reps: Array<{ scaleFactor: number; width: number; height: number; buffer: Buffer }> = [];

    const mockNativeImage = {
      createEmpty: () => ({
        addRepresentation: (rep: { scaleFactor: number; width: number; height: number; buffer: Buffer }) => {
          reps.push(rep);
        },
        isEmpty: () => reps.length === 0,
      }),
    };
    const mockWin = {
      isDestroyed: () => false,
      setOverlayIcon: (icon: unknown, description: string) => {
        overlayCalls.push({ icon, description });
      },
      once: vi.fn(),
      on: vi.fn(),
    };
    const mockApp = {
      setBadgeCount: (n: number) => badgeCounts.push(n),
    };

    const badge = createTaskbarBadge({
      app: mockApp,
      nativeImage: mockNativeImage,
      getWindow: () => mockWin,
      platform: "win32",
    });

    const res = badge.handleEvent({
      type: "snapshot",
      rows: [
        makeSession({ topicId: "top_a", sessionId: "s_a", unread: 2 }),
        makeSession({ topicId: "top_b", sessionId: "s_b", status: "needs_you", pendingCount: 2 }),
        makeSession({
          topicId: "top_c",
          sessionId: "s_c",
          pendingDecision: { decisionId: "d1", messageId: "m1", title: "路线选择", question: "选哪个？" },
        }),
        makeSession({ topicId: "top_d", sessionId: "s_d", unread: 1, lastTurnFailed: true }),
        makeSession({ topicId: "top_e", sessionId: "s_e", role: "subchat", reportToParent: true, unread: 3 }),
        makeSession({ topicId: "top_f", sessionId: "s_f", role: "subchat", residentPage: "plugin:literature", unread: 2 }),
        makeSession({ topicId: "top_g", sessionId: "s_g", status: "needs_you", workerState: "asking_bot", pendingCount: 1 }),
        makeSession({ topicId: "top_h", sessionId: "s_h", archived: true, unread: 1 }),
        makeSession({ topicId: "__topic_creator__:1", sessionId: "s_tc", unread: 1 }),
      ],
    });

    expect(res.total).toBe(5);
    expect(res.pendingCount).toBe(2);
    expect(res.decisionCount).toBe(1);
    expect(res.completedCount).toBe(1);
    expect(res.failedCount).toBe(1);
    expect(overlayCalls).toHaveLength(1);
    expect(overlayCalls[0].icon).not.toBeNull();
    expect(overlayCalls[0].description).toContain("2 项待确认");
    expect(overlayCalls[0].description).toContain("1 项待决策");
    expect(overlayCalls[0].description).toContain("1 个已完成");
    expect(overlayCalls[0].description).toContain("1 个出错");
    expect(badgeCounts).toEqual([5]);
    expect(reps.map((r) => r.scaleFactor)).toEqual([1, 1.5, 2]);

    // Marking top_a read decrements to 4; stale lower seq is ignored.
    badge.handleEvent({ type: "update", session: makeSession({ topicId: "top_a", sessionId: "s_a", unread: 0, seq: 2 }) });
    expect(badge.summary().total).toBe(4);
    badge.handleEvent({ type: "update", session: makeSession({ topicId: "top_a", sessionId: "s_a", unread: 5, seq: 1 }) });
    expect(badge.summary().total).toBe(4);

    // Clearing all remaining items clears the overlay icon to null.
    badge.handleEvent({ type: "snapshot", rows: [] });
    expect(badge.summary().total).toBe(0);
    expect(overlayCalls.at(-1)).toEqual({ icon: null, description: "" });
    expect(badgeCounts.at(-1)).toBe(0);
  });

  it.each(["home", "parallel"])("suppresses %s completed count while another worker in the same topic is still running", (role) => {
    const badge = createTaskbarBadge({ platform: "win32" });
    badge.handleEvent({
      type: "snapshot",
      rows: [
        makeSession({ topicId: "top_1", sessionId: "home_1", role, status: "idle", unread: 1, seq: 2 }),
        makeSession({ topicId: "top_1", sessionId: "sub_1", role: "subchat", reportToParent: true, status: "replying", seq: 2 }),
      ],
    });
    expect(badge.summary().total).toBe(0);

    badge.handleEvent({
      type: "update",
      session: makeSession({ topicId: "top_1", sessionId: "sub_1", role: "subchat", reportToParent: true, status: "idle", seq: 3 }),
    });
    expect(badge.summary().total).toBe(1);
    expect(badge.summary().completedCount).toBe(1);
  });

  it("suppresses home/parallel completed count when topic has an interrupted or failed session", () => {
    const badge = createTaskbarBadge({ platform: "win32" });
    badge.handleEvent({
      type: "snapshot",
      rows: [
        makeSession({ topicId: "top_int", sessionId: "home_i", role: "home", status: "idle", unread: 1, seq: 2 }),
        makeSession({
          topicId: "top_int",
          sessionId: "sub_i",
          role: "subchat",
          reportToParent: true,
          status: "idle",
          workerState: "failed",
          interruptedByRestart: true,
          seq: 2,
        }),
        makeSession({ topicId: "top_err", sessionId: "home_e", role: "home", status: "idle", unread: 1, lastTurnFailed: true, seq: 2 }),
        makeSession({ topicId: "top_err", sessionId: "par_e", role: "parallel", status: "idle", unread: 1, seq: 2 }),
      ],
    });
    expect(badge.summary().completedCount).toBe(0);
    expect(badge.summary().failedCount).toBe(1);
    expect(badge.summary().total).toBe(1);
  });

  it("re-applies overlay icon when window becomes ready-to-show or restored and deduplicates attachWindow", () => {
    const handlers = new Map<string, () => void>();
    const setOverlayIcon = vi.fn();
    let currentWin: Record<string, unknown> | null = null;
    const mockNativeImage = {
      createFromBuffer: (buf: Buffer) => ({ buf }),
    };

    const badge = createTaskbarBadge({
      nativeImage: mockNativeImage,
      getWindow: () => currentWin,
      platform: "win32",
    });

    badge.handleEvent({
      type: "update",
      session: makeSession({ topicId: "top_1", sessionId: "s_1", unread: 1, seq: 2 }),
    });
    expect(setOverlayIcon).not.toHaveBeenCalled();

    currentWin = {
      isDestroyed: () => false,
      setOverlayIcon,
      once: (evt: string, fn: () => void) => handlers.set(evt, fn),
      on: (evt: string, fn: () => void) => handlers.set(evt, fn),
    };
    badge.attachWindow(currentWin);
    badge.attachWindow(currentWin); // duplicate attach must be ignored
    expect(setOverlayIcon).toHaveBeenCalledTimes(1);

    handlers.get("restore")?.();
    expect(setOverlayIcon).toHaveBeenCalledTimes(2);
  });
});
