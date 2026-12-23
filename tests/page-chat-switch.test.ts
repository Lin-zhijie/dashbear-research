/// <reference types="vite/client" />
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { PageChatProps, PageState } from "../desktop/renderer-src/page-chat-types.js";
import { PageChat } from "../desktop/renderer-src/views/page-chat/PageChat.js";
import { DiscussionMemory, remember } from "../desktop/renderer-src/views/page-chat/memory.js";
import { deferredReads, scopeKey } from "../desktop/renderer-src/views/page-chat/state.js";

const props: PageChatProps = {
  topicId: "topic-switch", pageId: "tasks", visible: true,
  context: { key: "run_a", runId: "run_a", title: "样本" },
  onResult: vi.fn(), onOpenSession: vi.fn(),
};
const page: PageState = {
  version: 1, defaultName: "任务助手", discussionId: "room",
  messages: [{ id: "1", turnId: "t", createdAt: 1, author: "甲", sessionId: "s", type: "user", text: "已核对甲组" }],
  candidates: [], members: [], related: [],
};

it("文件与大纲返回同一任务时首帧已有正文，跨课题、页面和 Run 不复用", async () => {
  const render = (other: Partial<PageChatProps> = {}) => renderToStaticMarkup(createElement(PageChat, { ...props, ...other }));
  expect(render()).toContain("正在读取讨论");
  const memory = remember(scopeKey(props));
  let finish!: (data: PageState) => void;
  const load = vi.fn(() => new Promise<PageState>(resolve => { finish = resolve; }));
  const reads = Array.from({ length: 10 }, () => remember(scopeKey(props)).read(props, load));
  expect(load).toHaveBeenCalledTimes(1);
  finish(page);
  await Promise.all(reads);
  expect(render()).toContain("已核对甲组");
  for (const other of [{ topicId: "else" }, { pageId: "files" }, { context: { ...props.context, runId: "run_b" } }])
    expect(render(other)).not.toContain("已核对甲组");
  const failed = vi.fn(async () => { throw Error("暂时离线"); });
  await expect(memory.read(props, failed)).rejects.toThrow("暂时离线");
  expect(render()).toContain("已核对甲组");
  await memory.read(props, async input => {
    expect(input.discussionId).toBe("room");
    return { ...page, messages: [] };
  });
  expect(render()).not.toContain("已核对甲组");
});

it("切换版本、另问或发消息使旧读取失效，迟到的正文不能复活", async () => {
  const memory = new DiscussionMemory();
  let finish!: (data: PageState) => void;
  const slow = () => new Promise<PageState>(resolve => { finish = resolve; });
  const old = memory.read(props, slow);
  const next = { ...page, version: 2 };
  await memory.read({ ...props, context: { ...props.context, revision: "2" } }, async () => next);
  finish(page);
  expect(await old).toBeUndefined();
  expect(memory.latest).toBe(next);
  const late = memory.read(props, slow);
  memory.invalidateRead();
  memory.save({ ...page, discussionId: "room-b" });
  finish(page);
  expect(await late).toBeUndefined();
  expect(memory.latest?.discussionId).toBe("room-b");
  for (let i = 0; i < 12; i++) new DiscussionMemory().save(page);
  expect(memory.latest).toBeUndefined();
  await memory.read(props, async input => {
    expect(input.discussionId).toBe("room-b");
    return page;
  });
});

it("重访时立即离开取消补读，首访和读取中的事件只保留一次后续更新", async () => {
  vi.useFakeTimers();
  try {
    let finish!: () => void;
    const load = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
    for (let i = 0; i < 10; i++) {
      const visit = deferredReads(load);
      visit.schedule();
      visit.stop();
    }
    await vi.advanceTimersByTimeAsync(500);
    expect(load).not.toHaveBeenCalled();
    const current = deferredReads(load);
    current.schedule(true);
    await vi.advanceTimersByTimeAsync(0);
    for (let i = 0; i < 100; i++) current.schedule();
    await vi.advanceTimersByTimeAsync(800);
    expect(load).toHaveBeenCalledTimes(1);
    finish();
    await vi.advanceTimersByTimeAsync(180);
    expect(load).toHaveBeenCalledTimes(2);
    current.stop();
    finish();
  } finally { vi.useRealTimers(); }
});
