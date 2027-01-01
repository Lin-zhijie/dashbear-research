/// <reference types="vite/client" />
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { ChatMessage, ChatSnapshot } from "../desktop/renderer-src/chat-types.js";
import type { PageMember, PageState } from "../desktop/renderer-src/page-chat-types.js";
import { Messages } from "../desktop/renderer-src/views/page-chat/Messages.js";
import { ConversationFeed } from "../desktop/renderer-src/views/conversation/ConversationFeed.js";
import { project, replyGroup, turns } from "../desktop/renderer-src/views/sessions/logic.js";
import { dispatchKey, dispatchLayout } from "../desktop/renderer-src/views/conversation/work.js";
import { elapsed, turnTime, conversationTurns, type Entry } from "../desktop/renderer-src/views/conversation/work.js";

const row = (id: string, type: ChatMessage["type"], rest: Partial<Entry> = {}): Entry => ({
  id,
  turnId: "t",
  createdAt: 1,
  type,
  text: id,
  ...rest,
});
const command = (id: string, fields: Partial<ChatMessage["tool"]> = {}) =>
  row(id, "tool", {
    tool: { kind: "command", name: "commandExecution", input: "test-" + id, status: "completed", ...fields },
  });

const example = [
  row("q", "user"),
  row("comment", "assistant", { phase: "commentary", settled: false }),
  command("one", { status: "failed", exitCode: 1, durationMs: 167, error: "<找不到文件>" }),
  command("two", { outputState: "empty" }),
  command("mcp", { name: "read_run", kind: "mcp", server: "dashbear", input: "runId=18", detail: "已读取" }),
  command("search", { kind: "search", input: "论文的关键词", status: "unknown" }),
  command("search2", { kind: "search", input: "检索词", outputState: "hidden" }),
  row("a", "assistant", { settled: true, phase: "final_answer", turnDurationMs: 42000 }),
];

function page(messages: Entry[], activeTurnId?: string) {
  const state: PageState = {
    defaultName: "助手",
    version: 1,
    related: [],
    hasEarlier: true,
    members: [{ sessionId: "s", ...(activeTurnId ? { activeTurnId } : {}) } as PageMember],
    candidates: [],
    messages: messages.map((m, readSeq) => ({ readSeq, sessionId: "s", author: "文献专家", ...m })),
  };
  return renderToStaticMarkup(
    React.createElement(Messages, {
      topicId: "p",
      state,
      busy: false,
      act: vi.fn(),
      loadEarlier: vi.fn(),
    }),
  );
}

async function timeline(snapshot: ChatSnapshot, composer?: React.ReactNode) {
  vi.stubGlobal("window", { dashbear: { chat: {} } });
  try {
    const entry = "../desktop/renderer-src/views/sessions/Timeline.js";
    const { Timeline } = await import(entry);
    return renderToStaticMarkup(
      React.createElement(Timeline, {
        snapshot,
        listener: { current: null },
        insert: vi.fn(),
        branch: vi.fn(),
        jump: vi.fn(),
        fail: vi.fn(),
        title: "课题",
      }, composer),
    );
  } finally {
    vi.unstubAllGlobals();
  }
}

const receiptText = "【子会话自动回报】执行者「核验者」已完成本轮执行。\n结果可靠";
const dispatchRows = [
  row("prompt", "user"),
  row("assign", "notice", { dispatch: { id: "A", kind: "assignment", state: "running" }, dispatchedSessionId: "sub" }),
  row("首答", "assistant", { settled: true }),
  row("report", "user", { turnId: "r", text: receiptText, internalDispatch: true, dispatch: { id: "A", kind: "report" } }),
  { ...command("verify"), turnId: "r", dispatch: { id: "A", kind: "work" } as const },
  row("核验中", "assistant", { turnId: "r", dispatch: { id: "A", kind: "work" } }),
  row("插话", "user", { turnId: "r", steer: true }),
  row("again", "notice", { turnId: "r", dispatch: { id: "A", kind: "assignment" } }),
  row("报告", "assistant", { turnId: "end", dispatch: { id: "A", kind: "final", state: "completed" } }),
];

it("消息操作留在首答下方，派工入口独立，自动回报不触发思考占位，完结后报告留在外层", async () => {
  const render = (end: number) => timeline({
    session: { sessionId: "s", topicId: "p", seq: end, provider: "codex", status: "replying", activeTurnId: "r" },
    messages: dispatchRows.slice(0, end),
  } as ChatSnapshot);
  expect(await render(2)).toContain("正在派工中");
  expect(await render(4)).not.toContain("正在思考");
  expect(await render(6)).not.toMatch(/核验中|核验者|test-verify/);
  const html = await render(9);
  expect(html).toMatch(/首答.*插话.*aria-expanded="false".*派工已完成.*报告/s);
  expect(html.match(/class="ct-dispatch"/g)).toHaveLength(1);
  expect(html).toMatch(/id="msg-插话".*?<\/article><button class="ct-dispatch".*?查看过程<\/span>.*?<\/button><article[^>]*id="msg-报告"/s);
  const first = html.split('id="msg-首答"')[1]!.split("</article>")[0]!;
  expect(first).toContain('aria-label="复制消息"');
  expect(first).toContain('aria-label="回复"');
  expect(first).toContain('aria-label="从此处分支"');
  expect(first).toContain('class="bc-actions"');
  expect(first).not.toContain("ct-dispatch");
  expect(html).not.toContain("首答操作");
  expect(html).not.toContain("ct-dispatch-panel");
  expect(html).not.toMatch(/正在派工中|核验中|核验者|test-verify/);
});

it("主聊天与归档中，点正文子元素收起派工，操作控件、拖选和会话外的点击不收起", async () => {
  vi.stubGlobal("window", { dashbear: { chat: {} } });
  try {
    const { shouldDismissDispatch } = await import("../desktop/renderer-src/views/sessions/useHistory.js");
    const content = { closest: () => null };
    const control = { closest: () => ({}) };
    const selection = { isCollapsed: true, anchorNode: content };
    const pane = {
      contains: (node: unknown) => node === content || node === control || node === pane,
      closest: () => null,
      ownerDocument: { getSelection: () => selection },
    };
    const click = (target: unknown, button = 0, defaultPrevented = false) =>
      shouldDismissDispatch({ currentTarget: pane, target, button, defaultPrevented } as unknown as React.MouseEvent<HTMLDivElement>);
    expect(click(pane)).toBe(true);
    expect(click(content)).toBe(true);
    expect(click(control)).toBe(false);
    expect(click({ closest: () => null })).toBe(false);
    expect(click(content, 1)).toBe(false);
    expect(click(content, 0, true)).toBe(false);
    selection.isCollapsed = false;
    expect(click(content)).toBe(false);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("聊天记录与输入区共用派工详情的定位容器，输入区在滚动区之外", async () => {
  const html = await timeline({
    session: { sessionId: "s", topicId: "p", seq: 9, provider: "codex", status: "idle" },
    messages: dispatchRows,
  } as ChatSnapshot, React.createElement("div", { className: "bc-composer-area" }));
  expect(html).toMatch(/class="bc-conversation"><div class="bc-stream">.*class="ct-dispatch".*<\/div><div class="bc-composer-area"><\/div><\/div>$/s);
});

it("多批次固定在滚动区外、输入框上方，插话、后续答复和待处理提示留在主区", async () => {
  const a = row("A", "notice", { dispatch: { id: "A", kind: "assignment", state: "running", title: "全译批注" } });
  const b = row("B", "notice", { dispatch: { id: "B", kind: "assignment", state: "waiting", title: "排版精修" } });
  const html = await timeline({
    session: { sessionId: "s", topicId: "p", seq: 10, provider: "codex", status: "idle", activeDispatches: [a, b] },
    messages: [a, ...dispatchRows.slice(2, 7), b,
      row("需确认", "assistant", { dispatch: { id: "B", kind: "attention", state: "waiting" } }),
      row("补充问题", "user", { turnId: "new" }),
      row("后续答复", "assistant", { turnId: "new", settled: true })],
  } as ChatSnapshot, React.createElement("div", { className: "bc-composer-area" }));
  const [stream, dock] = html.split('<section class="ct-dispatch-dock"');
  expect(stream).toMatch(/首答.*插话.*需确认.*补充问题.*后续答复.*<\/article><\/div><\/div>.*<\/div>$/s);
  expect(stream).not.toMatch(/ct-dispatch|核验中|核验者/);
  expect(dock).toMatch(/data-fold-anchor="B".*2 批 · 1 批等你确认.*全译批注、排版精修.*查看过程.*<\/section><div class="bc-composer-area">/s);
  expect(html.match(/class="ct-dispatch"/g)).toHaveLength(1);
  for (const selected of [a, b]) {
    const open = dispatchFeed([a, b], [a, b], selected.id);
    expect(open).toContain('role="group" aria-label="切换派工批次"');
    expect(open).toContain('aria-pressed="true">' + (selected === a ? "1 · 全译批注" : "2 · 排版精修"));
    expect(open).toContain('data-row="' + selected.id + '"');
    expect(open).not.toContain('data-row="' + (selected === a ? "B" : "A") + '"');
  }
});

function dispatchFeed(messages: Entry[], anchors: Entry[], selected?: string, tail = messages) {
  return renderToStaticMarkup(React.createElement(ConversationFeed<Entry>, {
    messages, session: { sessionId: "s" }, earlier: true, later: tail !== messages,
    dispatchView: { key: selected ? dispatchKey(selected, undefined, "s") : undefined,
      select: vi.fn(), scroll: { current: null }, locate: vi.fn(), readOrigin: vi.fn() },
    dispatchDock: { anchors, tail, reveal: null, locate: vi.fn() },
    scope: () => ({ topicId: "p", sessionId: "s" }), active: () => false,
    decorate: m => React.createElement("article", { "data-row": m.id }),
  }));
}

it.each(["final", "attention"] as const)("旧派工在页外，追问答复后紧接多段 %s，仍能打开一次过程", kind => {
  const dispatch = { id: "A", state: "completed" as const, kind };
  const rows = [
    row("追问", "user", { steer: true }), row("回答", "assistant", { settled: true }),
    row("首段", "assistant", { dispatch, phase: "final_answer" }),
    row("末段", "assistant", { dispatch, phase: "final_answer" }),
  ];
  const html = dispatchFeed(rows, [], "A");
  expect(html).toMatch(/data-row="回答"><\/article><button class="ct-dispatch".*派工已完成.*<\/button><article data-row="首段".*data-row="末段"/s);
  expect(html.match(/class="ct-dispatch"/g)).toHaveLength(1);
  expect(html).toMatch(/定位派工起点.*正在读取派工过程/s);
  expect(dispatchFeed([row("待确认", "assistant", { dispatch: { ...dispatch, state: "waiting" } })], []))
    .not.toContain("派工已完成");
  expect(dispatchFeed([row("空", "assistant", { text: " ", dispatch })], [])).not.toContain("派工已完成");
});

it("两批逆序交付时按正文排，先交付的一批保持选中，新派工单列在输入区", () => {
  const assignment = (id: string, done: boolean) => row(id, "notice", {
    dispatch: { id, kind: "assignment", state: done ? "completed" : "running", title: "任务" + id,
      ...(done ? { terminalId: id + "首段" } : {}) },
  });
  const answer = (id: string, kind: "final" | "attention") => ["首段", "末段"].map(part =>
    row(id + part, "assistant", { dispatch: { id, kind, state: "completed", terminalId: id + "首段" } }));
  const a = assignment("A", false);
  const b = assignment("B", true);
  const c = assignment("C", false);
  const question = row("早先确认", "assistant", { dispatch: { id: "B", kind: "attention", state: "completed", terminalId: "B首段" } });
  const first = [a, b, question, ...answer("B", "attention")];
  const open = dispatchFeed(first, [a], "B");
  expect(open).toMatch(/早先确认.*派工已完成.*任务B.*data-row="B首段".*ct-dispatch-dock.*任务A.*ct-dispatch-panel.*任务B.*data-row="B"/s);
  expect(open).not.toContain("切换派工批次");
  const done = [assignment("A", true), ...first.slice(1), ...answer("A", "final")];
  expect(dispatchFeed(done, [])).not.toContain("ct-dispatch-dock");
  const next = dispatchFeed([...done, c], [c]);
  expect(next).toMatch(/派工已完成.*任务B.*data-row="B首段".*data-row="B末段".*派工已完成.*任务A.*data-row="A首段".*ct-dispatch-dock.*任务C/s);
  expect(next.match(/class="ct-dispatch"/g)).toHaveLength(3);
  expect(dispatchFeed([question], [], "B", first)).toMatch(/ct-dispatch-panel.*任务B/);
});

it("搜索过程、翻到末段不重复挂条，汇报中断跟在原位置，恢复后只剩实时入口", () => {
  const d = { id: "A", state: "completed", terminalId: "首段" } as const;
  const work = row("过程", "assistant", { dispatch: { ...d, kind: "work" } });
  const end = row("末段", "assistant", { dispatch: { ...d, kind: "final" } });
  const origin = dispatchFeed([work], [], "A", [end]);
  expect(origin).toMatch(/ct-dispatch-panel.*定位最终汇报.*data-row="过程"/s);
  expect(origin).not.toContain('class="ct-dispatch"');
  expect(dispatchFeed([end], [])).not.toContain("派工已完成");
  const interrupted = row("stop", "notice", { dispatch: {
    id: "A", kind: "work", state: "interrupted", summaryInterrupted: true, terminalId: "stop",
  } });
  const messages = [row("上次答复", "assistant"), interrupted, row("重发", "user")];
  expect(dispatchFeed(messages, [])).toMatch(/上次答复.*汇报中断.*data-row="重发"/s);
  const resumed = row("A", "notice", { dispatch: { id: "A", kind: "assignment", state: "running" } });
  const live = dispatchFeed(messages, [resumed]);
  expect(live).not.toContain("汇报中断");
  expect(live.match(/class="ct-dispatch"/g)).toHaveLength(1);
});

it("旧页无首条通知也能查看实时批次，跨页去重，不把继承或已完结批次固定在输入区", () => {
  const a = row("A", "notice", { dispatch: { id: "A", kind: "assignment", state: "running" } });
  const report = dispatchRows[3]!;
  const messages = [{ ...a, inherited: true }, row("历史问题", "user"), report];
  const dock = { anchors: [a], tail: [report, dispatchRows[4]!] };
  const layout = dispatchLayout(messages, { sessionId: "s" }, true, dock);
  expect(layout.batches.map(b => b.messages[0]?.inherited)).toEqual([true]);
  expect(layout.pinned.map(b => b.messages.map(m => m.id))).toEqual([["A", "report", "verify"]]);
  expect(layout.pinned[0]?.indices).toEqual([-1, 2, -1]);
  const html = renderToStaticMarkup(React.createElement(ConversationFeed<Entry>, {
    messages: [row("历史问题", "user")], session: { sessionId: "s" }, later: true, reveal: { id: "A" },
    dispatchDock: { ...dock, reveal: null, locate: vi.fn() },
    scope: () => ({ topicId: "p", sessionId: "s" }), active: () => false,
    decorate: (m, _, body) => React.createElement("div", { "data-row": m.id }, body),
  }));
  expect(html).toMatch(/历史问题.*ct-dispatch-dock.*正在派工中.*查看过程.*关闭派工过程.*定位派工起点.*ct-receipt.*test-verify/s);
  expect(html.match(/class="ct-dispatch"/g)).toHaveLength(1);
  expect(dispatchLayout([a], undefined, false, { anchors: [], tail: [] }).pinned).toEqual([]);
  expect(dispatchLayout([a]).batches[0]?.state).toBe("running");
});

it("实时帧更新会话派工列表，跨页收尾、延迟旧帧和其他会话不会让固定条重现", () => {
  const scope = { sessionId: "s", topicId: "p" };
  const start = { ...scope, seq: 2, type: "appended" as const, message: row("A", "notice", {
    dispatch: { id: "A", kind: "assignment", state: "running" },
  }) };
  const first = project({
    session: { ...scope, seq: 1, activeDispatches: [] }, messages: [],
  } as unknown as ChatSnapshot, start)!;
  expect(first.session.activeDispatches).toEqual([start.message]);
  const tail = { ...first, earlier: true, messages: [dispatchRows[3]!] };
  const end = project(tail, { ...scope, seq: 3, type: "replacement", message: row("A", "notice", {
    dispatch: { id: "A", kind: "assignment", state: "completed", terminalId: "汇报", title: "翻译" },
  }) })!;
  expect(end.session.activeDispatches).toEqual([]);
  expect(end.messages[0]?.dispatch).toEqual({ id: "A", kind: "report", state: "completed", terminalId: "汇报", title: "翻译" });
  const updated = project(end, { ...scope, seq: 4, type: "replacement", message: row("A", "notice", {
    dispatch: { id: "A", kind: "assignment", state: "completed", terminalId: "首段" },
  }) })!;
  expect(updated.messages[0]?.dispatch?.terminalId).toBe("首段");
  const resumed = project(updated, { ...start, type: "replacement", seq: 5 })!;
  expect(resumed.messages[0]?.dispatch).toEqual({ id: "A", kind: "report", state: "running" });
  expect(project(end, start)).toBe(end);
  expect(project(end, { ...start, seq: 4, sessionId: "other" })).toBe(end);
});

it.each([false, true])("同一派工中断、恢复、再中断和收齐时只切换一次入口（首条在页外 %s）", async outside => {
  const scope = { sessionId: "s", topicId: "p" };
  const anchor = (state: "interrupted" | "running" | "completed") =>
    row("A", "notice", { dispatch: { id: "A", kind: "assignment", state } });
  const work = row("内部核验", "assistant", { dispatch: { id: "A", kind: "work", state: "interrupted" } });
  let snapshot = {
    earlier: outside,
    session: { ...scope, seq: 1, provider: "codex", status: "idle", activeDispatches: [] },
    messages: [...(outside ? [] : [anchor("interrupted")]), work, row("补充", "user", { turnId: "q" })],
  } as unknown as ChatSnapshot;
  const check = async (label: string) => {
    const html = await timeline(snapshot, React.createElement("div", { className: "bc-composer-area" }));
    expect(html.match(/class="ct-dispatch"/g)).toHaveLength(1);
    expect(html).toContain(label);
    expect(html).not.toContain("内部核验");
    if (label === "正在派工中") {
      expect(snapshot.session.activeDispatches?.map(m => m.id)).toEqual(["A"]);
      expect(html).toMatch(/补充.*ct-dispatch-dock.*正在派工中.*查看过程.*bc-composer-area/s);
      expect(html).not.toContain("派工中断");
    } else {
      expect(snapshot.session.activeDispatches).toEqual([]);
      expect(html).not.toMatch(/ct-dispatch-dock|正在派工中/);
      expect(html.indexOf(label)).toBeLessThan(html.indexOf("补充"));
    }
  };
  await check("派工中断");
  for (const [state, label] of [
    ["running", "正在派工中"], ["interrupted", "派工中断"], ["running", "正在派工中"], ["completed", "派工已完成"],
  ] as const) {
    snapshot = project(snapshot, {
      ...scope, type: "replacement", seq: snapshot.session.seq + 1, message: anchor(state),
    })!;
    if (state === "completed" && outside) {
      expect(await timeline(snapshot)).not.toContain('class="ct-dispatch"');
      snapshot = project(snapshot, { ...scope, type: "appended", seq: snapshot.session.seq + 1, message: dispatchRows.at(-1)! })!;
      expect(await timeline(snapshot)).toMatch(/补充.*派工已完成.*id="msg-报告"/s);
    } else await check(label);
  }
});

it("同轮内部派工文字不进入最终答复的复制、引用和回顶目标", () => {
  const work = dispatchRows[5]!;
  const final = { ...dispatchRows.at(-1)!, turnId: work.turnId };
  const groups = turns([work, final]);
  expect(groups.get(replyGroup(final))).toEqual({ first: final.id, last: final.id, text: final.text });
  expect(groups.get(replyGroup(work))?.text).toBe(work.text);
});

it("上下多轮用户消息与回复各自保留操作行，早期消息不依赖最近一条的可见性标记", async () => {
  const html = await timeline({
    session: { sessionId: "s", topicId: "p", seq: 4, provider: "codex", status: "idle" },
    messages: [
      row("q1", "user"), row("a1", "assistant", { settled: true }),
      row("q2", "user", { turnId: "t2" }), row("a2", "assistant", { turnId: "t2", settled: true }),
    ],
  } as ChatSnapshot);
  for (const id of ["q1", "a1", "q2", "a2"]) {
    const message = html.split('id="msg-' + id + '"')[1]!.split("</article>")[0]!;
    expect(message).toMatch(/class="bc-actions".*aria-label="复制消息".*aria-label="回复"/s);
    expect(message).toContain(id.startsWith("q") ? "回退到此处" : "从此处分支");
    expect(message).not.toContain("data-visible");
  }
});

it("定位展开派工与轮内工具，沿用二级回报条、消息身份和原下标", () => {
  const html = renderToStaticMarkup(React.createElement(ConversationFeed<Entry>, {
    messages: dispatchRows,
    reveal: { id: "verify" },
    scope: () => ({ topicId: "p", sessionId: "s" }),
    active: () => false,
    decorate: (m, index, body) => React.createElement("div", { "data-row": m.id + ":" + index }, body),
  }));
  expect(html.match(/aria-expanded="true"/g)).toHaveLength(2);
  const [outer, side] = html.split('class="ct-dispatch-panel"');
  expect(outer).toMatch(/首答:2.*插话:6.*查看过程.*报告:8/s);
  expect(outer).not.toContain("核验中:5");
  expect(side).toMatch(/关闭派工过程.*assign:1.*report:3.*ct-receipt.*data-history="verify".*核验中:5.*again:7/s);
  expect(side).not.toMatch(/插话:6|报告:8/);
  expect(html.match(/data-row=/g)).toHaveLength(8);
});

it("交错批次、跨会话同名派工、历史片段和人工介入互不影响", () => {
  const work = { id: "A", kind: "work" } as const;
  const rows = [
    row("q", "user", { internalDispatch: true, dispatch: { id: "A", kind: "question" } }),
    row("b", "notice", { dispatch: { id: "B", kind: "assignment", state: "running" } }),
    row("other", "assistant", { sessionId: "other", dispatch: work }),
    row("approval", "user", { internalDispatch: true, dispatch: { id: "A", kind: "approval" } }),
    row("manual", "notice", { dispatch: work, expertProposal: { roleId: "x", task: "确认" } }),
    row("request", "request", { dispatch: work }),
    row("stop", "error", { dispatch: work }),
    row("need", "assistant", { dispatch: { id: "A", kind: "attention", state: "waiting" } }),
    row("error", "error", { dispatch: { id: "B", kind: "attention", state: "interrupted" } }),
    row("real", "user", { text: receiptText, internalDispatch: false }),
    row("legacy", "user", { internalDispatch: true }),
  ];
  const { rows: outer, batches } = dispatchLayout(rows);
  expect(batches.map(b => [b.state, b.indices])).toEqual([["waiting", [0, 3]], ["interrupted", [1]], [undefined, [2]]]);
  expect(outer).toEqual(rows.slice(4));
  const html = page(rows);
  expect(html).toMatch(/等你确认.*派工中断.*派工过程/s);
  expect(html).not.toContain('<details class="ct-receipt"');
  expect(page([row("old", "user", { text: receiptText })])).toContain('<details class="ct-receipt"');
});

it("重新交接信任首条派工的新状态，队列随原批展开，缺页时仅在尾页补入口", () => {
  const messages = [
    row("A", "notice", { dispatch: { id: "A", kind: "assignment", state: "running" } }),
    row("已询问", "assistant", { dispatch: { id: "A", kind: "attention", state: "waiting" } }),
  ];
  const item = { id: "queued", dispatchId: "A", title: "核验", preview: "补充结果", createdAt: 2, kind: "report" as const };
  const session = { sessionId: "s", reportQueue: [item, { ...item, id: "other", dispatchId: "B" }] };
  const html = renderToStaticMarkup(React.createElement(ConversationFeed<Entry>, {
    messages, session, later: true, reveal: { id: "A" },
    scope: () => ({ topicId: "p", sessionId: "s" }),
    active: () => false,
    decorate: (m, index, body) => body,
  }));
  expect(html).toMatch(/正在派工中.*待交接.*核验.*补充结果/s);
  expect(html).not.toContain("等你确认");
  expect(html.match(/class="ct-dispatch"/g)).toHaveLength(1);
  expect(dispatchLayout([], session, true).batches).toHaveLength(0);
  expect(dispatchLayout([], session).batches.map(b => b.id)).toEqual(["A", "B"]);
  expect(dispatchLayout(messages, session).batches.map(b => b.queued.length)).toEqual([1, 1]);
});

it("侧边查看按执行者去重并计算批量回报，用户决策和最终答复都留在主区", () => {
  const messages = [
    ...dispatchRows.slice(0, 4),
    row("extra", "notice", { dispatchedSessionId: "sub", dispatch: { id: "A", kind: "assignment" } }),
    row("收齐", "user", { internalDispatch: true, turnId: "batch", dispatch: { id: "A", kind: "report" },
      text: "【子会话批量回报（共 3 条）】已合并" }),
    row("决定", "notice", { turnId: "batch", decision: {
      decisionId: "choose", title: "确认", question: "是否继续？", options: [], state: "pending",
    } }),
    dispatchRows.at(-1)!,
  ];
  const html = renderToStaticMarkup(React.createElement(ConversationFeed<Entry>, {
    messages, reveal: { id: "report" },
    scope: () => ({ topicId: "p", sessionId: "s" }), active: () => false,
    decorate: m => React.createElement("div", { "data-key": m.id }),
  }));
  const [outer, detail] = html.split('class="ct-dispatch-panel"');
  expect(outer).toMatch(/data-key="决定".*派工已完成.*data-key="报告"/s);
  expect(outer).not.toContain("位执行者");
  expect(detail).toContain("1 位执行者 · 4 条回报");
  expect(html).not.toContain("ct-dispatch-layer");
  expect(detail).toContain('data-key="收齐"');
  expect(detail).not.toMatch(/data-key="决定"|data-key="报告"/);
});

it("首页通知已滑出阅读窗口时同步派工状态，旧帧不回滚结论", async () => {
  vi.stubGlobal("window", { dashbear: { chat: {} } });
  try {
    const { applyChange } = await import("../desktop/renderer-src/views/sessions/useHistory.js");
    const page = { seq: 10, earlier: true, later: false, messages: [
      row("detail", "assistant", { dispatch: { id: "batch", kind: "work" } }),
    ] };
    const before = row("batch", "notice", { dispatch: { id: "batch", kind: "assignment", state: "running" } });
    const change = { topicId: "t", sessionId: "s", seq: 11, type: "replacement" as const };
    const next = applyChange(page, { ...change, message: { ...before, dispatch: {
      id: "batch", kind: "assignment", state: "completed",
    } } }, false);
    const layout = dispatchLayout(next.messages);
    expect(layout.batches).toHaveLength(0);
    expect(layout.byKey.get(dispatchKey("batch"))?.state).toBe("completed");
    expect(applyChange(next, { ...change, seq: 10, message: before }, false)).toBe(next);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("等待首条回复时只显示四字思考提示，回复出现后移除", async () => {
  const snapshot = {
    session: { sessionId: "s", topicId: "p", seq: 1, provider: "codex", status: "replying" },
    messages: [row("q", "user")],
  } as ChatSnapshot;
  const waiting = await timeline(snapshot);
  expect(waiting).toContain('role="status" aria-live="polite">正在思考</div>');
  expect(waiting).not.toContain("bc-thinking-dots");
  expect(await timeline({ ...snapshot, messages: example })).not.toContain("正在思考");
});

it("主聊天与常驻专家按相同的顺序展示耗时、连续活动、失败原因与结果", async () => {
  const main = await timeline({
    session: { sessionId: "s", topicId: "p", seq: 8, provider: "codex", status: "idle" },
    messages: example,
  } as ChatSnapshot);
  const side = page(example);
  expect(side).toContain("加载更早消息");
  expect(side).toContain("文献专家 · 用时");
  for (const html of [main, side]) {
    expect(html.match(/<button[^>]*aria-expanded="false"[^>]*data-fold-anchor/g)).toHaveLength(1);
    expect(html.match(/<details class="ct-group"/g)).toHaveLength(1);
    expect(html.match(/ct-call"/g)).toHaveLength(5);
    expect(html).not.toMatch(/<details[^>]* open=/);
    for (const text of [
      "用时 42 秒",
      "5 次调用",
      "1 次失败",
      "使用了 5 次工具",
      "错误",
      "1 次未收到结果",
      "167 毫秒",
      "退出码 1",
      "&lt;找不到文件&gt;",
      "没有输出",
      "结果已隐藏",
      "论文的关键词",
      "dashbear / read_run",
      "runId=18",
      "已读取",
    ])
      expect(html).toContain(text);
    expect(html).toMatch(/<small data-state="failed">退出码 1 · 167 毫秒<\/small>/);
    expect(html.indexOf("test-two")).toBeLessThan(html.indexOf("read_run"));
    expect(html.indexOf("read_run")).toBeLessThan(html.indexOf("论文的关键词"));
    expect(html.lastIndexOf("bc-md")).toBeGreaterThan(html.lastIndexOf("</details>"));
  }
});

it("运行时显示中间回复并保持组内调用收起，旧记录与不确定、取消、拒绝、截断分别说明", () => {
  const rows = [
    command("first", { status: "declined" }),
    command("second", { status: "cancelled" }),
    command("third", { detail: "部分输出", outputState: "truncated" }),
    command("last", { status: "running" }),
  ];
  const html = page(rows, "t");
  expect(html).toContain('aria-expanded="true"');
  expect(html).not.toMatch(/ct-group" open=/);
  for (const text of ["已拒绝", "已取消", "仅显示部分结果", "调用已取消", "等待结果"])
    expect(html).toContain(text);
  expect(html).not.toContain("次失败");
  expect(turnTime(849000)).toBe("14 分钟 9 秒");
  expect(elapsed(0)).toBe("0 毫秒");
  expect(elapsed(65100)).toBe("1 分 5 秒");
});

it("插话、任务、待确认请求、派工、错误和最终答复不进折叠内容", () => {
  const rows = [
    command("a"),
    row("steer", "user", { steer: true }),
    row("agent", "agent"),
    row("ask", "request", {
      request: {
        requestId: "rq",
        state: "pending",
        title: "批准读取？",
        kind: "approval",
        options: [{ id: "yes", label: "允许一次" }],
      },
    }),
    row("proposal", "notice", { expertProposal: { roleId: "literature", task: "整理资料" } }),
    row("error", "error"),
    row("final", "assistant", { phase: "final_answer" }),
    command("b"),
  ];
  expect(conversationTurns(rows).flatMap(t => t.activities.map(a => a.start))).toEqual([0, 7]);
  const html = page(rows);
  expect(html).toContain("允许一次");
  expect(html).toContain("确认派给独立会话");
  expect(html).toContain('role="alert"');
});

it("已处理审批默认坍缩为单行可展开记录，待处理长命令默认截断并提供展开按钮", () => {
  const longCmd =
    '"C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command "' +
    "Get-ChildItem -Recurse | Where-Object { $_.Length -gt 1024 } | Select-Object FullName,Length; ".repeat(4) +
    '"';
  const rows = [
    row("done-ask", "request", {
      request: {
        requestId: "req-done",
        state: "answered",
        decision: "仅允许一次",
        title: longCmd,
        kind: "approval",
        options: [{ id: "allow", label: "仅允许一次" }],
      },
    }),
    row("live-ask", "request", {
      request: {
        requestId: "req-live",
        state: "pending",
        title: longCmd,
        kind: "approval",
        options: [
          { id: "deny", label: "取消本轮" },
          { id: "allow", label: "仅允许一次" },
        ],
      },
    }),
  ];
  const html = page(rows);
  expect(html).toContain('class="bc-request-record" data-state="answered"');
  expect(html).not.toMatch(/bc-request-record"[^>]* open=/);
  expect(html).toContain("已选择 · 仅允许一次");
  expect(html).toContain("powershell · Get-ChildItem");
  expect(html).toContain('class="bc-request-cmd is-clamped"');
  expect(html).toContain("展开完整命令");
});

it("自动直启的派工记录在有最终回复后自动收拢进工作过程折叠区，手工待确认派工卡留在外层", () => {
  const rows = [
    row("u", "user"),
    row("dispatched", "notice", {
      expertProposal: { roleId: "general", task: "迁移" },
      dispatchedSessionId: "sess-worker-1",
    }),
    row("manual", "notice", {
      expertProposal: { roleId: "literature", task: "待确认整理" },
    }),
    row("final", "assistant", { phase: "final_answer", settled: true }),
  ];
  const turns = conversationTurns(rows);
  expect(turns).toHaveLength(1);
  expect(turns[0]!.activities.map((a) => a.start)).toEqual([1]);
});

it("窗口内只统计已知活动，不跨轮、跨成员或越过中途插入的任务合组", () => {
  const rows = Array.from({ length: 240 }, (_, i) => command(String(i)));
  const marks = conversationTurns(rows, true);
  expect(marks).toHaveLength(1);
  const long = page(rows);
  expect(long).toContain("240 次调用");
  expect(long).toContain("执行了 240 条命令");
  expect(long).not.toContain("test-239");
  expect(marks[0]).toMatchObject({ partial: true, activities: [{ kind: "calls", start: 0, end: 240 }] });
  expect(page([{ ...rows[0]!, activityTruncated: true }, rows[1]!])).toContain("部分记录");
  const split = conversationTurns([
    { ...rows[0]!, sessionId: "a" },
    { ...rows[1]!, sessionId: "b" },
    { ...rows[2]!, sessionId: "b", turnId: "other" },
    row("task", "agent"),
    rows[3]!,
  ]);
  expect(split.flatMap(t => t.activities.map(a => a.start))).toEqual([0, 1, 2, 4]);
});

it("交错发言不合并，旧记录里没有后续答复的正文和显式回答均保留", () => {
  const from = (id: string, sessionId: string) => ({ ...command(id), sessionId });
  const spans = conversationTurns([from("first", "a"), from("second", "b"), from("third", "a")]);
  expect(new Set(spans.map((w) => w.key)).size).toBe(3);
  for (const phase of ["partial_answer", "final_answer", undefined] as const) {
    const answer = row("text", "assistant", phase ? { phase } : {});
    expect(conversationTurns([answer, command("after")])[0]!.activities[0]!.start).toBe(1);
  }
  const clip = page([
    command("old", { name: "research_list_runs", kind: "dynamic", error: "连接中断", status: "failed" }),
  ]);
  expect(clip).toContain("1 次失败");
  expect(clip).toContain("连接中断");
});

it("旧事件名可还原活动类别，保留原有摘要并说明缺失的结果", () => {
  const legacy = page([
    row("old1", "tool", { tool: { name: "commandExecution", status: "completed", detail: "早期摘要" } }),
    row("old2", "tool", { tool: { name: "commandExecution", status: "failed" } }),
    row("old3", "tool", { tool: { name: "webSearch", status: "unknown" } }),
  ]);
  expect(legacy).toContain("使用了 3 次工具");
  expect(legacy).toContain("早期摘要");
  expect(legacy).toContain("搜索");
  expect(legacy).toContain("回执中没有可显示的失败说明");
  expect(legacy).not.toContain("commandExecution");
});

it("收尾后仅保留最终答复，展开可见三段说明和各自独立的 3、20、5 次调用", () => {
  const search = (n: number) => Array.from({ length: n }, (_, i) =>
    command("s" + n + "-" + i, { kind: "search" }));
  const rows = [
    row("问题", "user"),
    row("先查看课题", "assistant", { phase: "commentary", settled: false }),
    command("list", { kind: "dynamic", status: "failed" }), command("shell"),
    command("expert", { kind: "dynamic", status: "failed" }),
    row("改查公开材料", "assistant"),
    ...search(20),
    row("核查证据", "assistant", { phase: "commentary" }),
    ...search(5),
    row("最后的答复", "assistant", { phase: "final_answer", turnDurationMs: 30000 }),
  ];
  const [turn] = conversationTurns(rows);
  expect(turn!.activities.filter(a => a.kind === "calls").map(a => [a.start, a.end]))
    .toEqual([[2, 5], [6, 26], [27, 32]]);
  expect(turn!.activities.filter(a => a.kind === "reply").map(a => a.start)).toEqual([1, 5, 26]);
  const html = page(rows);
  expect(html.match(/用时 30 秒/g)).toHaveLength(1);
  expect(html).toContain("28 次调用");
  expect(html).toContain("2 次失败");
  expect(html.match(/hidden="" class="ct-interim ct-activities"/g)).toHaveLength(3);
  expect(html.match(/hidden="" class="ct-work ct-activities"/g)).toHaveLength(3);
  const order = ["问题", "用时", "先查看课题", "test-list", "改查公开材料", "搜索了 20 次", "核查证据", "搜索了 5 次", "最后的答复"];
  // Markdown 在挂载后渲染，静态快照用正文行的标识核对次序。
  const positions = order.map(text => html.indexOf(rows.some(m => m.id === text) ? 'data-read="' + text + '"' : text));
  expect(positions).not.toContain(-1);
  expect(positions).toEqual([...positions].sort((a, b) => a - b));
});

it("纯文字的进度也随最终答复折起，单条回答不出现空开关", () => {
  const opening = row("开始", "assistant", { phase: "commentary" });
  const result = row("结论", "assistant", { settled: true });
  expect(page([opening, result])).toContain("ct-interim");
  expect(page([result])).not.toContain('data-fold-anchor');
  expect(page([opening, result], "t")).not.toContain('hidden="" class="ct-interim');
});

it("不把插话前的答复、缺尾的最后一段和明确的最终答复遮住", () => {
  const words = row("说明", "assistant");
  const parts = (rows: Entry[]) => conversationTurns(rows).flatMap(t => t.activities.filter(p => p.kind === "reply"));
  expect(parts([words, command("one"), row("steer", "user", { steer: true }), row("final", "assistant", { settled: true })])).toEqual([]);
  expect(parts([{ ...words, phase: "final_answer" }, command("two"), row("end", "assistant")])).toEqual([]);
  expect(parts([{ ...words, settled: false }, command("three"), row("stop", "error")])).toEqual([]);
  expect(conversationTurns([words, row("next", "assistant")], false, true)[0]!.activities).toEqual([]);
  expect(parts([words, { ...words, id: "else", sessionId: "b" }, row("final", "assistant", { settled: true })])
    .map(p => p.id)).toEqual(["说明"]);
});

it("已答审批和完成的子任务归入中间过程，仍需处理的子任务保留", () => {
  const agent = { id: "agent", name: "专家", entries: [], omitted: 0 };
  const rows = [
    row("done", "agent", { agent: { ...agent, status: "completed" } }),
    row("running", "agent", { agent: { ...agent, status: "running" } }),
    row("answered", "request", { request: { requestId: "r", state: "answered", title: "批准？", kind: "approval", options: [] } }),
    row("final", "assistant", { settled: true }),
  ];
  expect(conversationTurns(rows)[0]!.activities.map(a => a.id)).toEqual(["done", "answered"]);
});

it("未显式落盘 turnDurationMs 的完整轮次按首尾时间戳与工具耗时兜底计算用时，不再退回工作过程", () => {
  const rows = [
    row("u", "user", { createdAt: 1_700_000_000_000 }),
    command("c1", { durationMs: 3200 }),
    { ...command("c2", { durationMs: 5000 }), createdAt: 1_700_000_010_000 },
    row("a", "assistant", { createdAt: 1_700_000_020_000, settled: true }),
  ];
  rows[1] = { ...rows[1]!, createdAt: 1_700_000_002_000 };
  const [turn] = conversationTurns(rows);
  expect(turn!.duration).toBe(20_000);
  const html = page(rows);
  expect(html).toContain("用时 20 秒");
  expect(html).not.toContain(">工作过程<");
});

it("同轮工具阶段推送的待决策卡片固定渲染在助手回答下方，遇轮内插话先结束前段", async () => {
  const decision = {
    decisionId: "dec-1",
    title: "拍板下一步冲刺路径",
    question: "决定下一步如何推进？",
    options: [
      { id: "a", label: "选项 A", recommended: true },
      { id: "b", label: "选项 B" },
    ],
    state: "pending" as const,
  };
  const rows: Entry[] = [
    row("u1", "user"),
    command("ask-tool", { name: "dashbear_ask_user", kind: "mcp" }),
    row("dec-msg", "notice", { decision }),
    row("ans-1", "assistant", { text: "先给你冷静的总结结论", settled: true, phase: "final_answer", turnDurationMs: 98000 }),
  ];
  const html = await timeline({
    session: { sessionId: "s", topicId: "p", seq: 4, provider: "codex", status: "idle" },
    messages: rows,
  } as ChatSnapshot);
  const ansPos = html.indexOf('data-history="ans-1"');
  const decPos = html.indexOf('data-decision="dec-1"');
  expect(ansPos).toBeGreaterThan(-1);
  expect(decPos).toBeGreaterThan(ansPos);

  const steeredRows: Entry[] = [
    row("u1", "user"),
    row("dec-1-msg", "notice", { decision: { ...decision, decisionId: "dec-before", state: "superseded" } }),
    row("ans-before", "assistant", { text: "插话前的回答" }),
    row("u-steer", "user", { text: "轮内补充指令", steer: true }),
    row("dec-2-msg", "notice", { decision: { ...decision, decisionId: "dec-after", state: "pending" } }),
    row("ans-after", "assistant", { text: "插话后的最终回答", settled: true, phase: "final_answer" }),
  ];
  const steeredHtml = await timeline({
    session: { sessionId: "s", topicId: "p", seq: 6, provider: "codex", status: "idle" },
    messages: steeredRows,
  } as ChatSnapshot);
  const pos = [
    steeredHtml.indexOf('data-history="ans-before"'),
    steeredHtml.indexOf('data-decision="dec-before"'),
    steeredHtml.indexOf('data-history="u-steer"'),
    steeredHtml.indexOf('data-history="ans-after"'),
    steeredHtml.indexOf('data-decision="dec-after"'),
  ];
  expect(pos.every((p) => p > -1)).toBe(true);
  expect(pos).toEqual([...pos].sort((a, b) => a - b));
});
