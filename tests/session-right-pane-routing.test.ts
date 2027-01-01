import { expect, it, vi } from "vitest";
import {
  builtInTabs,
  _resetSessionPaneCacheForTests,
  dispatchSessionPane,
  getSessionPaneSnapshot,
  patchSessionPaneSnapshot,
  subscribeSessionPane,
  type SessionPaneRequest,
} from "../desktop/renderer-src/views/sessions/session-pane-bus.js";
import { editorsFor, forgetEditors, sessionEditableFilesFor } from "../desktop/renderer-src/views/file-editors.js";
import { renderMarkdownWithToc } from "../packages/document-kit/src/markdown.js";

it("session-pane-bus 按顺序投递 file / board / artifact 请求，并在取消订阅后停止投递", () => {
  const received: SessionPaneRequest[] = [];
  const unsub = subscribeSessionPane((req) => received.push(req));

  dispatchSessionPane({ topicId: "top_1", kind: "file", path: "src/app.ts", anchor: "L42" });
  dispatchSessionPane({ topicId: "top_1", kind: "board" });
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
  expect(received[1]).toMatchObject({ kind: "board" });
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

it("Markdown 渲染器自动剥离文首 UTF-8 BOM，首行一级标题与 TOC 正常解析", () => {
  const { html, toc } = renderMarkdownWithToc("\uFEFF# 博士成果库规划 · 2026 年 12 月 23 日\n\n## 打开成果库时看到什么");
  expect(html).toContain('<h1 id="md-h-1">博士成果库规划 · 2026 年 12 月 23 日</h1>');
  expect(toc.map((t) => t.text)).toEqual(["博士成果库规划 · 2026 年 12 月 23 日", "打开成果库时看到什么"]);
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
