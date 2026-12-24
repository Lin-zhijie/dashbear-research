/// <reference types="vite/client" />
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { ChatMessage, ChatSnapshot } from "../desktop/renderer-src/chat-types.js";
import type { PageMember, PageState } from "../desktop/renderer-src/page-chat-types.js";
import { Messages } from "../desktop/renderer-src/views/page-chat/Messages.js";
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

it("主聊天与常驻专家按相同的顺序展示耗时、连续活动、失败原因与结果", async () => {
  vi.stubGlobal("window", { dashbear: { chat: {} } });
  try {
    const entry = "../desktop/renderer-src/views/sessions/Timeline.js";
    const { Timeline } = await import(entry);
    const snapshot = {
      session: { sessionId: "s", topicId: "p", seq: 8, provider: "codex", status: "idle" },
      messages: example,
    } as ChatSnapshot;
    const main = renderToStaticMarkup(
      React.createElement(Timeline, {
        snapshot,
        listener: { current: null },
        insert: vi.fn(),
        branch: vi.fn(),
        jump: vi.fn(),
        fail: vi.fn(),
        title: "课题",
      }),
    );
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
  } finally {
    vi.unstubAllGlobals();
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
