import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { ChatSession, ChatSnapshot } from "../desktop/renderer-src/chat-types.js";

vi.mock("../desktop/renderer-src/annotations/Annotations.js", () => ({
  Batch: () => null,
  useReading: () => ({
    topic: "top_test",
    notes: [],
    pending: false,
    composerFocusSeq: 0,
    takeComposerFocus: () => false,
    registerComposer: () => {},
    shelf: {
      get: () => ({ notes: [], pending: false }),
      start: () => {},
      finish: () => {},
    },
  }),
}));

let Composer: typeof import("../desktop/renderer-src/views/sessions/Composer.js").Composer;

beforeAll(async () => {
  (globalThis as Record<string, unknown>).sessionStorage = {
    getItem: () => null,
    setItem: () => {},
    removeItem: () => {},
  };
  (globalThis as Record<string, unknown>).window = {
    addEventListener: () => {},
    removeEventListener: () => {},
    setTimeout,
    clearTimeout,
    dashbear: {
      chat: {
        getModelPolicy: vi.fn(async () => ({ dispatch: { runningSendMode: "queue" } })),
        saveModelPolicy: vi.fn(async (p: unknown) => p),
      },
    },
  };
  ({ Composer } = await import("../desktop/renderer-src/views/sessions/Composer.js"));
});

function makeSession(overrides: Partial<ChatSession> = {}): ChatSession {
  return {
    topicId: "top_test",
    sessionId: "ses_home",
    role: "home",
    title: "课题 Bot",
    provider: "codex",
    model: "gpt-5.4",
    effort: "high",
    permission: "default",
    status: "idle",
    archived: false,
    updatedAt: 1,
    unread: 0,
    seq: 1,
    preview: "",
    generation: 1,
    ...overrides,
  };
}

function renderComposer(snapshotOverrides: Partial<ChatSnapshot> & { session?: Partial<ChatSession> } = {}): string {
  const { session: sessionOverrides, ...rest } = snapshotOverrides;
  const snapshot: ChatSnapshot = {
    session: makeSession(sessionOverrides),
    messages: [],
    usage: null,
    draft: { text: "", attachmentIds: [] },
    ...rest,
  };
  return renderToStaticMarkup(
    React.createElement(Composer, {
      snapshot,
      offline: false,
      branch: () => {},
      path: "/workspace",
      workspaceRoot: "/workspace",
      fail: () => {},
      select: async () => {},
      create: async () => {},
    }),
  );
}

function extractStatusBar(html: string): string {
  const match = html.match(/<div class="bc-status-bar">[\s\S]*?<\/div>/);
  return match ? match[0] : "";
}

describe("Composer 底部快捷提示栏常驻", () => {
  it("空闲与工作态均常驻渲染完全一致的底部快捷提示栏，避免状态切换跳动", () => {
    const idleHtml = renderComposer({ session: { status: "idle" } });
    const replyingHtml = renderComposer({ session: { status: "replying", activeTurnId: "turn_1" } });
    const needsYouHtml = renderComposer({ session: { status: "needs_you", activeTurnId: "turn_1" } });

    const idleBar = extractStatusBar(idleHtml);
    const replyingBar = extractStatusBar(replyingHtml);
    const needsYouBar = extractStatusBar(needsYouHtml);

    expect(idleBar).toContain('class="bc-status-bar"');
    expect(idleBar).toContain('class="bc-status-pill bc-mode-toggle"');
    expect(idleBar).toContain("Enter：排队续发");
    expect(idleBar).toContain('class="bc-status-hint"');
    expect(idleBar).toContain("Ctrl+Enter 立即引导 · Esc 停止");

    expect(replyingBar).toBe(idleBar);
    expect(needsYouBar).toBe(idleBar);
  });

  it("空闲态触发限额受限或高上下文占用时，告警胶囊与常驻快捷提示同栏并存", () => {
    const warnHtml = renderComposer({
      session: {
        status: "idle",
        nativeId: "native_1",
        provider: "codex",
        serviceLimit: { blocked: true, message: "限额已满" },
      },
      usage: { used: 190_000, limit: 200_000 },
    });

    const bar = extractStatusBar(warnHtml);
    expect(bar).toContain("限额受限 · 点击核对");
    expect(bar).toContain("上下文占用偏高 · 建议 /compact");
    expect(bar).toContain("Enter：排队续发");
    expect(bar).toContain("Ctrl+Enter 立即引导 · Esc 停止");
  });

  it("样式层锁定底栏最小高度并对齐悬浮输入态右侧留白", () => {
    const chatCss = readFileSync(resolve("desktop/renderer-src/views/sessions/chat.css"), "utf8");
    const floatingCss = readFileSync(
      resolve("desktop/renderer-src/views/sessions/floating-session.css"),
      "utf8",
    );
    expect(chatCss).toMatch(/\.bc-status-bar\s*\{[^}]*box-sizing:\s*border-box;[^}]*min-height:\s*32px;/);
    expect(floatingCss).toContain('.bc-main[data-floating-chat="input"] .bc-status-bar');
  });
});
