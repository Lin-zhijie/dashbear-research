import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { ChatMessage, ChatSnapshot, Outbox, QueuedInput } from "../desktop/renderer-src/chat-types.js";
import { acceptedInput, dispatchOnly, dispatchPreview } from "../desktop/renderer-src/views/sessions/DispatchWait.js";
import { conversationTurns } from "../desktop/renderer-src/views/conversation/work.js";

const scope = { topicId: "t", sessionId: "s" };
const item: QueuedInput = {
  clientOperationId: "front", text: "保留导读", attachments: [], attachmentIds: [], waitingForDispatch: true,
  quote: { messageId: "old", text: "引用内容" }, confirmedReading: "阅读批注",
};
const box: Outbox = { version: "v", items: [item], paused: "" };
const session = { ...scope, role: "home", status: "replying", provider: "codex", seq: 24,
  activeTurnId: "report", internalDispatchBusy: true } as ChatSnapshot["session"];

it("只在宿主确认的内部交接期间接收第一条前台消息，暂停和失败交回待发区处理", () => {
  expect(dispatchOnly(session)).toBe(true);
  const ordinary = { ...session };
  delete ordinary.internalDispatchBusy;
  expect(dispatchOnly(ordinary)).toBe(false);
  expect(dispatchOnly({ ...session, status: "needs_you" })).toBe(false);
  expect(dispatchOnly(session, box)).toBe(false);
  expect(acceptedInput(box)).toBe(item);
  expect(acceptedInput({ ...box, paused: "请核对" })).toBeUndefined();
  expect(acceptedInput({ ...box, items: [{ ...item, failure: { reason: "prepare" } }] })).toBeUndefined();
  const projected = dispatchPreview(item);
  expect(projected).toMatchObject({ reading: item.confirmedReading, quote: item.quote, internalDispatch: false });
  expect(conversationTurns([projected])[0]?.key).toBe(
    conversationTurns([{ ...projected, id: "actual", turnId: "new" }])[0]?.key);
});

async function render(outbox: Outbox, extra: ChatMessage[] = [], offline = false) {
  vi.stubGlobal("window", { dashbear: { chat: {} } });
  try {
    const { Timeline } = await import("../desktop/renderer-src/views/sessions/Timeline.js");
    const { Queue } = await import("../desktop/renderer-src/views/sessions/DraftTools.js");
    const snapshot = {
      session, usage: null, draft: { text: "", attachmentIds: [], outbox },
      messages: [
        { id: "A", createdAt: 1, type: "notice", turnId: "first", text: "已派出", dispatch: { id: "A", kind: "assignment", state: "running" } },
        { id: "answer", createdAt: 2, type: "assistant", turnId: "first", text: "首答", settled: true },
        { id: "work", createdAt: 3, type: "assistant", turnId: "report", text: "内部细节", dispatch: { id: "A", kind: "work" } },
        ...extra,
      ],
    } as ChatSnapshot;
    const queue = React.createElement(Queue, { scope, text: "", box: outbox, locked: false, legacyLocked: false,
      change: vi.fn(), running: true, canSteer: false, needsYou: false, dispatch: vi.fn(), fail: vi.fn() });
    return renderToStaticMarkup(React.createElement(Timeline, { snapshot, offline, listener: { current: null },
      insert: vi.fn(), branch: vi.fn(), jump: vi.fn(), fail: vi.fn(), title: "课题" }, queue));
  } finally {
    vi.unstubAllGlobals();
  }
}

it("主聊天直接显示已受理消息，可立即打断，内部工作和普通待发列表不重复该消息", async () => {
  const html = await render(box);
  expect(html).toMatch(/msg-answer.*保留导读.*等待主 Bot 处理完当前回报.*立即打断.*撤回.*ct-dispatch-dock/s);
  expect(html).not.toMatch(/内部细节|正在思考|待发队列|自动发送队列|msg-dispatch-input/);
  expect(html).toContain("引用内容");
  expect(html).toContain("阅读批注");
  const mixed = await render({ ...box, items: [item, { clientOperationId: "next",
    attachmentIds: [], attachments: [], text: "第二句" }] });
  expect(mixed.match(/保留导读/g)).toHaveLength(1);
  expect(mixed).toMatch(/待发队列 · 1.*第二句/s);
  expect(await render(box, [], true)).not.toContain("立即打断");
});

it("真实行先于出队快照到达时无重复，重启暂停时退回可恢复的待发区", async () => {
  const html = await render(box, [{ ...dispatchPreview(item), id: "actual", turnId: "new", delivery: "dispatching" }]);
  expect(html.match(/保留导读/g)).toHaveLength(1);
  expect(html).toContain("msg-actual");
  expect(html).not.toMatch(/立即打断|等待主 Bot|待发队列/);
  const paused = await render({ ...box, paused: "重启后请确认" });
  expect(paused).toMatch(/待发队列 · 1.*重启后请确认.*保留导读/s);
  expect(paused).not.toContain("立即打断");
});
