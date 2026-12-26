/// <reference types="vite/client" />
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { ChatBridge, ChatFrame, ChatSession, ChatSnapshot, HistoryPage } from "../desktop/renderer-src/chat-types.js";
import { writingDraft } from "../desktop/renderer-src/views/sessions/draftHandoff.js";
import { scopeOf } from "../desktop/renderer-src/views/sessions/logic.js";
import {
  forgetHistory, previewSnapshot, recentHistory, recentTopicSessions, rememberHistory, rememberTopicSessions, watchConversation,
} from "../desktop/renderer-src/views/sessions/recentHistory.js";

const session = (sessionId: string, topicId = "alpha"): ChatSession => ({
  sessionId, topicId, role: "subchat", title: sessionId, provider: "codex", status: "idle",
  preview: "", archived: false, seq: 400, generation: 0, updatedAt: 1, unread: 2,
});
const history = (n: number): HistoryPage => ({
  earlier: true, later: n < 400, seq: n,
  messages: Array.from({ length: 120 }, (_, i) => ({
    id: "m" + (n - 120 + i), type: "assistant", text: "公开内容", createdAt: i, turnId: "turn",
  })),
});
const snapshot = (s: ChatSession): ChatSnapshot => ({
  session: s, ...history(400), draft: { text: "旧草稿", attachmentIds: [] }, usage: null,
});
const unchanged = (s: ChatSession): ChatFrame => ({
  ...scopeOf(s), type: "snapshot", seq: s.seq, session: s, historyUnchanged: true,
  draft: { text: "已落盘草稿", attachmentIds: [] }, usage: null, messages: [],
});

it("首访没有占位数据，切回时首帧同步显示上次窗口，不启用输入和审批", async () => {
  vi.stubGlobal("window", { dashbear: { chat: {} } });
  try {
    const path = "../desktop/renderer-src/views/sessions/Conversation.js";
    const { default: Conversation } = await import(path);
    const selected = session("read");
    const render = () => renderToStaticMarkup(React.createElement(Conversation, {
      selected, bot: { topicId: "alpha", homeChatId: "home" }, topic: { id: "alpha" },
    }));
    expect(render()).toContain("正在读取会话");
    const page = history(200);
    rememberHistory(snapshot(selected), page);
    const html = render();
    expect(html).toContain('data-history="m80"');
    expect(html).toContain("inert");
    expect(html).not.toMatch(/正在读取会话|旧草稿|<textarea|data-history="m399"/);
    expect(previewSnapshot({ ...selected, status: "needs_you" }, page).session)
      .toMatchObject({ unread: 0, status: "idle", seq: -1 });
  } finally {
    vi.unstubAllGlobals();
  }
});

it("只有最新的 32 个会话可回看，按课题隔离，归档和工作会话不可复用", () => {
  for (let i = 0; i < 33; i++) rememberHistory(snapshot(session(String(i))), history(400));
  expect(recentHistory(session("0"))).toBeUndefined();
  expect(recentHistory(session("1"))).toBeDefined();
  const s = session("32");
  expect(recentHistory({ ...s, archived: true })).toBeUndefined();
  expect(recentHistory({ ...s, role: "worker" })).toBeUndefined();
  expect(recentHistory({ ...s, residentPage: "files" })).toBeUndefined();
  expect(recentHistory(session("32", "beta"))).toBeUndefined();
  forgetHistory(s);
  expect(recentHistory(s)).toBeUndefined();
});

function bridge() {
  const stop = vi.fn();
  const subscribe = vi.fn<ChatBridge["subscribe"]>(() => stop);
  const receive = vi.fn(), retry = vi.fn(), fail = vi.fn();
  const open = (s: ChatSession) =>
    watchConversation({ subscribe }, scopeOf(s), recentHistory(s), receive, retry, fail);
  return { stop, subscribe, receive, retry, fail, open };
}

it("快速切换时每次仅订阅一次，忽略旧页迟到的帧，尾页与回看窗口各用自己的水位", async () => {
  const a = session("A"), b = session("B");
  const { open, stop, subscribe, receive, retry, fail } = bridge();
  let leave = open(a);
  await Promise.resolve();
  expect(subscribe.mock.calls[0]?.[0]).toEqual(scopeOf(a));
  const tail = snapshot(a);
  rememberHistory(tail, history(200));
  leave();
  leave = open(b);
  await Promise.resolve();
  leave();
  leave = open(a);
  await Promise.resolve();
  expect(subscribe).toHaveBeenCalledTimes(3);
  expect(subscribe.mock.calls[2]?.[0]).toEqual({ ...scopeOf(a), historySeq: 400 });
  subscribe.mock.calls[0]![1](unchanged(a));
  subscribe.mock.calls[1]![2]?.("旧连接失效");
  const send = subscribe.mock.calls[2]![1];
  send(unchanged(b));
  expect(receive).not.toHaveBeenCalled();
  send(unchanged(a));
  const [live, frame] = receive.mock.calls[0]!;
  expect(live.draft.text).toBe("已落盘草稿");
  expect(live.messages).toBe(tail.messages);
  expect(frame.messages).toBe(tail.messages);
  expect(frame.earlier).toBe(true);
  const update = { ...scopeOf(a), type: "replacement" as const, seq: 401,
    message: { ...tail.messages.at(-1)!, text: "新内容" } };
  send(update);
  send(update);
  expect(receive).toHaveBeenCalledTimes(2);
  expect(receive.mock.calls[1]![0].messages.at(-1)?.text).toBe("新内容");
  send({ ...update, seq: 403 });
  expect(retry).toHaveBeenCalledOnce();
  expect(fail).not.toHaveBeenCalled();
  leave();
  expect(stop).toHaveBeenCalledTimes(3);
});

it("等同会话写入完成，隐藏页不再发请求，错误水位回退为全量读取", async () => {
  const a = session("draft");
  const { open, subscribe, retry, receive } = bridge();
  rememberHistory(snapshot(a), history(400));
  const done = writingDraft(a);
  const leave = open(a);
  await Promise.resolve();
  expect(subscribe).not.toHaveBeenCalled();
  leave();
  done();
  await new Promise(resolve => setImmediate(resolve));
  expect(subscribe).not.toHaveBeenCalled();
  const close = open(a);
  await Promise.resolve();
  subscribe.mock.calls[0]![1](unchanged({ ...a, seq: 401 }));
  expect(receive).not.toHaveBeenCalled();
  expect(retry).toHaveBeenCalledOnce();
  close();
});

it("草稿保存不阻塞其他会话，完整快照覆盖旧内容，断线后丢弃缓存与迟到帧", async () => {
  const a = session("writing"), b = session("other");
  const { open, subscribe, receive, fail, stop } = bridge();
  rememberHistory(snapshot(a), history(400));
  const done = writingDraft(a);
  const leaveA = open(a), leaveB = open(b);
  await Promise.resolve();
  expect(subscribe).toHaveBeenCalledExactlyOnceWith(scopeOf(b), expect.any(Function), expect.any(Function));
  leaveB();
  done();
  await new Promise(resolve => setImmediate(resolve));
  const [, send, offline] = subscribe.mock.calls[1]!;
  const live = { ...a, seq: 405, status: "needs_you" as const, pendingCount: 1 };
  const full: ChatFrame = {
    ...snapshot(live), ...scopeOf(a), type: "snapshot", seq: 405,
    messages: history(405).messages, draft: { text: "刚保存的草稿", attachmentIds: [] },
  };
  send(full);
  expect(receive.mock.calls[0]![0].messages.at(-1)?.id).toBe("m404");
  expect(receive.mock.calls[0]![0].draft.text).toBe("刚保存的草稿");
  offline?.("断开");
  send({ ...full, seq: 406 });
  leaveA();
  expect(fail).toHaveBeenCalledExactlyOnceWith("断开");
  expect(recentHistory(a)).toBeUndefined();
  expect(receive).toHaveBeenCalledOnce();
  expect(stop).toHaveBeenCalledTimes(2);
});

it("首帧快照超时自动重试或显式报错，空错误信息不会永久卡死在「正在读取会话…」；课题会话目录缓存支持首帧秒开", async () => {
  vi.useFakeTimers();
  try {
    const a = session("stall");
    const stop = vi.fn();
    const subscribe = vi.fn<ChatBridge["subscribe"]>(() => stop);
    const receive = vi.fn(), retry = vi.fn(), fail = vi.fn();

    // 1. 首次超时自动触发一次重连
    const leave1 = watchConversation({ subscribe }, scopeOf(a), undefined, receive, retry, fail, {
      timeoutMs: 100,
      canRetryOnTimeout: true,
    });
    await vi.advanceTimersByTimeAsync(120);
    expect(retry).toHaveBeenCalledOnce();
    expect(fail).not.toHaveBeenCalled();
    leave1();

    // 2. 二次仍超时则显式触发 fail，绝不永远停留在「正在读取会话…」
    const leave2 = watchConversation({ subscribe }, scopeOf(a), undefined, receive, retry, fail, {
      timeoutMs: 100,
      canRetryOnTimeout: false,
    });
    await vi.advanceTimersByTimeAsync(120);
    expect(fail).toHaveBeenCalledWith("读取会话超时，请点击重新读取");
    leave2();

    // 3. 即使底层抛空字符串，也给出非空错误文案以露出重试按钮
    const failEmpty = vi.fn();
    const leave3 = watchConversation({ subscribe }, scopeOf(a), undefined, receive, retry, failEmpty, {
      timeoutMs: 0,
    });
    await Promise.resolve();
    subscribe.mock.calls.at(-1)?.[2]?.("");
    expect(failEmpty).toHaveBeenCalledWith("读取会话失败，请点击重新读取");
    leave3();

    // 4. 课题会话目录缓存按 topicId 隔离并可立即读取
    rememberTopicSessions("topic-uet", {
      bot: { topicId: "topic-uet", homeChatId: "home-uet", title: "课题 Bot", provider: "agy" },
      sessions: [session("home-uet", "topic-uet")],
      dispatchers: { "home-uet": { name: "课题 Bot" } },
    });
    expect(recentTopicSessions("topic-uet")?.bot.homeChatId).toBe("home-uet");
    expect(recentTopicSessions("topic-other")).toBeUndefined();
  } finally {
    vi.useRealTimers();
  }
});
