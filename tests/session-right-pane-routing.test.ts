import { expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  builtInTabs,
  _resetSessionPaneCacheForTests,
  dispatchSessionPane,
  getSessionPaneSnapshot,
  patchSessionPaneSnapshot,
  subscribeSessionPane,
  type SessionPaneRequest,
} from "../desktop/renderer-src/views/sessions/session-pane-bus.js";
import { RightSidebar } from "../desktop/renderer-src/views/page-chat/RightSidebar.js";
import { editorsFor, forgetEditors, sessionEditableFilesFor } from "../desktop/renderer-src/views/file-editors.js";
import { normalizeBoardRunItem, sessionsForRun } from "../desktop/renderer-src/views/sessions/SessionRightPane.js";
import { renderMarkdownWithToc } from "../packages/document-kit/src/markdown.js";
import type { ChatSession } from "../desktop/renderer-src/chat-types.js";

it("session-pane-bus 按顺序投递 file / run / artifact 请求，并在取消订阅后停止投递", () => {
  const received: SessionPaneRequest[] = [];
  const unsub = subscribeSessionPane((req) => received.push(req));

  dispatchSessionPane({ topicId: "top_1", kind: "file", path: "src/app.ts", anchor: "L42" });
  dispatchSessionPane({ topicId: "top_1", kind: "run", runId: "run_1", path: "README.md" });
  dispatchSessionPane({
    topicId: "top_1",
    kind: "artifact",
    item: {
      id: "literature:paper:smith2025",
      pluginId: "literature",
      pluginName: "文献台",
      objectKind: "paper",
      key: "smith2025",
      path: "literature/papers/smith2025/paper.pdf",
      page: 3,
      preview: { kind: "pdf", title: "Smith 2025", path: "literature/papers/smith2025/paper.pdf", page: 3 },
    },
  });
  unsub();
  dispatchSessionPane({ topicId: "top_1", kind: "terminal" });

  expect(received).toHaveLength(3);
  expect(received[0]).toMatchObject({ kind: "file", path: "src/app.ts", anchor: "L42" });
  expect(received[1]).toMatchObject({ kind: "run", runId: "run_1", path: "README.md" });
  expect(received[2]).toMatchObject({
    kind: "artifact",
    item: { pluginId: "literature", key: "smith2025", preview: { kind: "pdf", page: 3 } },
  });
});

it("会话右侧栏的可编辑文件状态按会话独立隔离，不与文件页或其他会话串标签", () => {
  const topicId = "top_iso_test";
  try {
    const topicEditors = editorsFor(topicId);
    const sessA = sessionEditableFilesFor(topicId, "sess_a");
    const sessB = sessionEditableFilesFor(topicId, "sess_b");

    sessA.open("AGENTS.md", true);
    sessA.open("notes.md");

    expect(sessA.treeOpen).toBe(true);
    expect(sessA.tabs.map((t) => t.path)).toEqual(["AGENTS.md", "notes.md"]);
    expect(sessB.tabs).toHaveLength(0);
    expect(topicEditors.tabs).toHaveLength(0);

    patchSessionPaneSnapshot(topicId, "sess_a", { tab: "files", filePath: "AGENTS.md", fileTreeOpen: true });
    expect(getSessionPaneSnapshot(topicId, "sess_a")).toMatchObject({
      tab: "files",
      filePath: "AGENTS.md",
      fileTreeOpen: true,
    });
    expect(getSessionPaneSnapshot(topicId, "sess_b")).toMatchObject({ openTabs: [], tab: null, bottomTab: null });

    topicEditors.open("paper.tex", true);
    expect(topicEditors.tabs.map((t) => t.path)).toEqual(["paper.tex"]);
    expect(sessA.tabs.map((t) => t.path)).toEqual(["AGENTS.md", "notes.md"]);
    expect(sessB.tabs).toHaveLength(0);
  } finally {
    forgetEditors(topicId);
  }
});

it("normalizeBoardRunItem 正确解包 listRuns 返回的 { run, progress } 结构", () => {
  const item = normalizeBoardRunItem({
    run: {
      id: "run_abc",
      title: "博士成果库盘点与规划",
      goal: "盘点 17 个候选文件",
      runType: "explore",
      lastActivityAt: "2026-12-23T13:00:00.000Z", patchCount: 2,
    },
    progress: { summary: "已完成第一批候选核验" },
  });
  expect(item).toMatchObject({
    id: "run_abc",
    title: "博士成果库盘点与规划",
    runType: "explore",
    progressSummary: "已完成第一批候选核验",
    totalPatches: 2, updatedAt: "2026-12-23T13:00:00.000Z",
  });
});

it("插件页右侧栏携带原会话时，切换对象不丢失原会话页签，且显式展示双页签而非下拉菜单", () => {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: store.get.bind(store),
    setItem: store.set.bind(store),
    removeItem: store.delete.bind(store),
  });
  try {
    const htmlPaperA = renderToStaticMarkup(createElement(RightSidebar, {
      topicId: "top_1",
      origin: "sess_home",
      pageId: "plugin:literature",
      visible: true,
      context: { key: "paper_a", title: "论文 A" },
      toolLabel: "",
      setToolHost: vi.fn(),
      onOpenSession: vi.fn(),
      onResult: vi.fn(),
    }));
    const htmlPaperB = renderToStaticMarkup(createElement(RightSidebar, {
      topicId: "top_1",
      origin: "sess_home",
      pageId: "plugin:literature",
      visible: true,
      context: { key: "paper_b", title: "论文 B" },
      toolLabel: "",
      setToolHost: vi.fn(),
      onOpenSession: vi.fn(),
      onResult: vi.fn(),
    }));
    for (const html of [htmlPaperA, htmlPaperB]) {
      expect(html).toContain('role="tablist"');
      expect(html).toContain('data-testid="right-tab-session"');
      expect(html).toContain('data-testid="right-tab-expert"');
      expect(html).toContain("本页专家");
      expect(html).toContain("← 回会话");
      expect(html).not.toContain("<select");
    }
  } finally {
    vi.unstubAllGlobals();
  }
});

it("Markdown 渲染器自动剥离文首 UTF-8 BOM，首行一级标题与 TOC 正常解析", () => {
  const { html, toc } = renderMarkdownWithToc("\uFEFF# 博士成果库规划 · 2026 年 12 月 23 日\n\n## 打开成果库时看到什么");
  expect(html).toContain('<h1 id="md-h-1">博士成果库规划 · 2026 年 12 月 23 日</h1>');
  expect(toc.map((t) => t.text)).toEqual(["博士成果库规划 · 2026 年 12 月 23 日", "打开成果库时看到什么"]);
});

it("sessionsForRun 准确识别各字段关联的子会话，过滤归档项并按动工状态优先排序", () => {
  const base = {
    topicId: "top_1",
    provider: "codex" as const,
    archived: false,
    preview: "",
    unread: 0,
    updatedAt: 100,
    seq: 1,
    generation: 1,
  };
  const sessions: ChatSession[] = [
    { ...base, sessionId: "s_home", title: "课题 Bot", role: "home", status: "idle", linkedRuns: [{ id: "run_1", title: "R1", status: "active" }] },
    { ...base, sessionId: "s_idle", title: "实验核验", role: "subchat", status: "idle", runId: "run_1", updatedAt: 200 },
    { ...base, sessionId: "s_wait", title: "补丁审查", role: "subchat", status: "needs_you", currentRunId: "run_1", updatedAt: 150 },
    { ...base, sessionId: "s_live", title: "论文梳理", role: "subchat", status: "replying", runIds: ["run_1"], updatedAt: 120 },
    { ...base, sessionId: "s_arch", title: "旧子会话", role: "subchat", status: "replying", archived: true, runId: "run_1" },
    { ...base, sessionId: "s_other", title: "其他任务", role: "subchat", status: "replying", runId: "run_2" },
  ];
  const matched = sessionsForRun(sessions, "run_1");
  expect(matched.map((s) => s.sessionId)).toEqual(["s_live", "s_wait", "s_idle", "s_home"]);
});

it("五个课题页面与终端均可恢复为右栏上下分栏，保留旧看板键", () => {
  const store = new Map<string, string>();
  const localStorage = { getItem: (key: string) => store.get(key), setItem: (key: string, value: string) => store.set(key, value) };
  vi.stubGlobal("window", { localStorage });
  try {
    expect(builtInTabs).toEqual(["board", "tasks", "reports", "files", "git", "terminal"]);
    for (const [index, tab] of builtInTabs.entries()) {
      const bottomTab = builtInTabs[(index + 1) % builtInTabs.length]!;
      patchSessionPaneSnapshot("test", "chat", { openTabs: [tab, bottomTab], tab, bottomTab });
      _resetSessionPaneCacheForTests();
      expect(getSessionPaneSnapshot("test", "chat")).toMatchObject({ openTabs: [tab, bottomTab], tab, bottomTab });
    }
  } finally {
    _resetSessionPaneCacheForTests();
    vi.unstubAllGlobals();
  }
});
