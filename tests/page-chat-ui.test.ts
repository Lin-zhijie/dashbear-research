/// <reference types="vite/client" />
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { PageChatProps, PageMember, PageState } from "../desktop/renderer-src/page-chat-types.js";
import { PageChat } from "../desktop/renderer-src/views/page-chat/PageChat.js";
import { Messages } from "../desktop/renderer-src/views/page-chat/Messages.js";
import { parseLink } from "../desktop/renderer-src/links.js";
import { renderMarkdown } from "@dashbear/document-kit/markdown";
import {
  actionInput, Drafts, draftKey, scopeKey, deferredReads, finished,
} from "../desktop/renderer-src/views/page-chat/state.js";

const props: PageChatProps = {
  topicId: "topic", pageId: "plugin:diagram", visible: true,
  originSessionId: "home", context: { key: "fig", title: "图 3", selection: "节点" },
  onOpenSession: vi.fn(), onResult: vi.fn(),
};
const state: PageState = {
  discussionId: "discussion", version: 8, activeId: "first", defaultName: "绘图助手",
  members: [], messages: [], candidates: [], related: [],
};

it("收起和隐藏不需要宿主、不预读历史，文件页没有常驻身份", () => {
  const { originSessionId, ...fresh } = props;
  const render = (update: Partial<PageChatProps>) =>
    renderToStaticMarkup(React.createElement(PageChat, { ...fresh, ...update }));
  expect(render({ visible: false })).toBe("");
  expect(render({ label: "聊这张图" })).toContain("聊这张图");
  expect(render({})).toContain("问 AI");
  expect(render({ pageId: "files" })).toContain("问这份文件");
  expect(render({ pageId: "files" })).not.toContain("文件助手");
  expect(render({ pageId: "tasks" })).toContain("问这项任务");
  expect(render({ pageId: "plugin:other", label: "问文献" })).toContain("问文献");
  const origin = render({ originSessionId: originSessionId! });
  expect(origin).toBe(render({}));
  expect(origin).not.toMatch(/is-docked|pc-launch|回原对话|固定到右侧/);
  expect(scopeKey(props)).toBe(scopeKey(fresh));
});

it("聊天链接只向工作台交付课题内路径，不把页面常驻身份带到其他页面", () => {
  const root = "D:/work/topic";
  const from = { topicId: "topic", sessionId: "home" };
  expect(renderMarkdown("[本地](runs/a.md) [网页](https://example.com)")).toContain('data-rel-href="runs/a.md"');
  expect(renderMarkdown("[网页](https://example.com)")).not.toContain("data-rel-href");
  const parse = (href: string) => parseLink({ ...from, href, workspaceRoot: root }, []);
  expect(parse("./runs/a%20b.md#intro")).toEqual({ topicId: "topic", type: "file", path: "runs/a b.md", anchor: "intro" });
  expect(parse("D:/work/topic/x.pdf")).toEqual({ topicId: "topic", type: "file", path: "x.pdf" });
  expect(parse("https://example.com")).toEqual({ topicId: "topic", type: "web", url: "https://example.com" });
  for (const href of ["file:///D:/work/other/a", "../other/a", "%2e%2e/a", "javascript:run()", "x:script", "#section", "//external/share"]) {
    expect(() => parse(href)).toThrow();
  }
});

it("同名对象、群组、私询与接话人的草稿独立，换选区或来路保留原讨论草稿", () => {
  const key = scopeKey(props);
  const original = draftKey(props, state);
  for (const update of [
    { topicId: "y" }, { pageId: "files" },
    { context: { ...props.context, key: "other" } },
  ]) expect(draftKey({ ...props, ...update }, state)).not.toBe(original);
  expect(draftKey(props, { ...state, discussionId: "group2" })).not.toBe(original);
  expect(draftKey(props, { ...state, activeId: "second" })).not.toBe(original);
  expect(draftKey(props, state, "consult")).not.toBe(original);
  expect(draftKey({ ...props, originSessionId: "other" }, { ...state, version: 9 })).toBe(original);
  const next = { ...props, context: { ...props.context, selection: "别处" } };
  expect(scopeKey(next)).toBe(key);
  expect(actionInput(next, state, { action: "send" }).context.selection).toBe("别处");
});

it("重启恢复本机文字草稿，已发消息只清自己的版本，存储不可用时保留当前窗口草稿", () => {
  const db = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: db.get.bind(db), setItem: db.set.bind(db), removeItem: db.delete.bind(db),
  });
  try {
    const key = draftKey(props, state);
    const first = new Drafts();
    first.set(key, "明天继续");
    expect([...db.values()]).toEqual(["明天继续"]);
    expect(key).not.toContain("节点");
    const restored = new Drafts();
    expect(restored.get(key)).toBe("明天继续");
    expect(restored.get(draftKey(props, { ...state, activeId: "guest" }))).toBe("");
    restored.set(key, "第二条");
    first.sent(key, "明天继续");
    expect(new Drafts().get(key)).toBe("第二条");
    restored.sent(key, "第二条");
    expect(db.size).toBe(0);
  } finally { vi.unstubAllGlobals(); }
  const draft = new Drafts();
  draft.set("x", "本机");
  draft.sent("x", "旧稿");
  expect(draft.get("x")).toBe("本机");
});

it("投递保留版本和目标，显式留言不插话，邀请不带未发正文", () => {
  for (const action of ["send", "queue"] as const) {
    expect(actionInput(props, state, { action, text: "改图" }, "once")).toMatchObject({
      action, targetId: "first", clientOperationId: "once", version: 8, discussionId: "discussion",
      context: props.context, text: "改图",
    });
    expect(actionInput(props, state, { action })).not.toHaveProperty("originSessionId");
  }
  expect(actionInput(props, state, { action: "invite", targetId: "other" })).not.toHaveProperty("text");
  for (const action of ["invite", "dispatch", "consult"] as const) {
    const input = actionInput({ ...props, context: { ...props.context, path: "fig.xml", detail: "正文" } },
      state, { action, messageId: "proposal" });
    expect(input.context).toEqual({ key: "fig", title: "图 3", path: "fig.xml" });
  }
  expect(actionInput(props, state, { action: "resume", discussionId: "last" }).discussionId).toBe("last");
});

it("公屏展示真实工具回执，保留任务材料并隔离私有推理和私询历史", () => {
  const message = { id: "1", turnId: "t", author: "甲", sessionId: "s", createdAt: 1 };
  const view = renderToStaticMarkup(React.createElement(Messages, {
    topicId: props.topicId, busy: false, act: vi.fn(), reference: "fig.xml", state: {
      ...state, observers: [{ title: "私询对象" } as PageMember],
      members: [{ sessionId: "s", title: "甲", provider: "codex", model: "gpt-6.3" } as PageMember],
      candidates: [{ sessionId: "b", title: "乙", provider: "claude", model: "claude-opus" } as PageMember],
      messages: [
        { ...message, id: "q", type: "user", text: "说明依据" },
        { ...message, id: "q2", type: "user", text: "旧问题", inherited: true },
        { ...message, type: "thinking", text: "隐藏推理" },
        { ...message, id: "tool", type: "tool", text: "未经筛选的文本",
          tool: { kind: "command", name: "commandExecution", input: "Get-Item chart.xml", status: "failed",
            exitCode: 1, error: "找不到文件", durationMs: 72 } },
        { ...message, id: "2", type: "notice", text: "建议询问", pageSource: "另一张图",
          proposal: { action: "consult", targetId: "b", question: "这张图的依据？" } },
        { ...message, id: "3", type: "notice", text: "已有方案",
          expertProposal: { roleId: "draw", task: "调整连线", inputs: ["chart.xml"] } },
      ],
    },
  }));
  expect(view).not.toMatch(/隐藏推理|未经筛选的文本|私询对象/);
  expect(view).toContain("1 次调用");
  expect(view).toContain("1 次失败");
  expect(view).toContain("Get-Item chart.xml");
  expect(view).toContain("退出码 1");
  expect(view).toContain("找不到文件");
  expect(view).not.toContain("本轮上下文");
  expect(view).toContain("调整连线");
  expect(view).toContain("来自 · 另一张图");
  expect(view).toContain("Codex · gpt-6.3");
  expect(view).toContain("Claude Code · claude-opus");
  expect(view).toContain("这张图的依据？");
  expect(view).toContain("fig.xml");
  expect(view).toContain("chart.xml");
  expect(view).toContain("确认派给独立会话");
});

it("迟到的完成信号不触发再次刷新", () => {
  const replying = { sessionId: "s", status: "replying", seq: 10 } as PageMember;
  const idle = { ...replying, status: "idle" as const, seq: 11 };
  expect(finished(replying, idle)).toBe(true);
  expect(finished(idle, idle)).toBe(false);
  expect(finished(replying, { ...idle, seq: 9 })).toBe(false);
  expect(finished(replying, { ...idle, sessionId: "other" })).toBe(false);
});

it("合并流式事件，慢读取期间只补一次，收起后不再读取", async () => {
  vi.useFakeTimers();
  try {
    let finish!: () => void;
    const slow = new Promise<void>(resolve => { finish = resolve; });
    const read = vi.fn(async () => slow);
    const updates = deferredReads(read);
    for (let i = 0; i < 100; i++) updates.schedule();
    await vi.advanceTimersByTimeAsync(180);
    expect(read).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 100; i++) updates.schedule();
    await vi.advanceTimersByTimeAsync(500);
    expect(read).toHaveBeenCalledTimes(1);
    finish();
    await vi.advanceTimersByTimeAsync(180);
    expect(read).toHaveBeenCalledTimes(2);
    updates.schedule();
    updates.stop();
    await vi.advanceTimersByTimeAsync(500);
    expect(read).toHaveBeenCalledTimes(2);
  } finally { vi.useRealTimers(); }
});
