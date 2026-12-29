import { afterEach, expect, it, vi } from "vitest";
import { dirty, FileEditors, editorsFor, forgetEditors, pruneSessionFiles, sessionEditableFilesFor, sessionFilesFor, _resetFileEditorsCacheForTests } from "../desktop/renderer-src/views/file-editors.js";
import { getSessionPaneSnapshot, patchSessionPaneSnapshot, _resetSessionPaneCacheForTests } from "../desktop/renderer-src/views/sessions/session-pane-bus.js";

afterEach(() => { vi.unstubAllGlobals(); });

it("单击只替换临时标签，双击或编辑后常驻，关闭回到相邻标签", () => {
  const group = new FileEditors();
  group.open("a.ts");
  const pinned = group.open("b.md");
  expect(group.open("b.md", true)).toBe(pinned);
  const draft = group.open("c.ts");
  draft.doc = { kind: "code", relativePath: draft.path, hash: "version", content: "" };
  group.edit(draft, "text");
  const other = group.open("other/b.md");
  expect(group.tabs).toEqual([pinned, draft, other]);
  expect(group.tabs.map(t => t.pinned)).toEqual([true, true, false]);
  expect(group.close(other)).toBe(draft.path);
  expect(dirty(draft)).toBe(true);
});

it("迟到的读取不重新打开文件，保存过程中继续输入仍标为未保存", async () => {
  const group = new FileEditors();
  let release!: (doc: object) => void;
  const later = () => new Promise(resolve => { release = resolve; });
  vi.stubGlobal("window", { dashbear: { saveTopicFile: later, readTopicFile: later } });
  const first = group.open("first.ts");
  const loading = group.read("id", first);
  const tab = group.open("a.md");
  release({ kind: "code", content: "old" });
  await loading;
  expect(first.doc).toBeUndefined();
  expect(group.tabs).toEqual([tab]);
  tab.doc = { kind: "markdown", relativePath: tab.path, hash: "v1", content: "" };
  group.edit(tab, "first");
  const saving = group.save("id", tab);
  group.edit(tab, "second");
  release({ hash: "v2", size: 5 });
  await saving;
  expect(tab.doc.content).toBe("first");
  expect(tab.text).toBe("second");
  expect(dirty(tab)).toBe(true);
});

it("会话文件树、阅读位置和标签不与其他会话或课题编辑器共用", () => {
  const a = sessionFilesFor("topic", "a");
  const b = sessionFilesFor("topic", "b");
  a.toggle();
  a.navigate("a.pdf");
  a.open(a.path).pdfPage = 8;
  a.expanded.add("docs/");
  a.treeFilter = "论文";
  expect(sessionFilesFor("topic","a").tabs[0]?.pdfPage).toBe(8);
  for (const other of [b, sessionFilesFor("other","a"), editorsFor("topic")]) {
    expect(other.tabs).toEqual([]);
    expect(other.treeFilter).toBe("");
    expect(other.expanded.has("docs/")).toBe(false);
  }
  expect(b.shown).toBe(false);
  pruneSessionFiles("topic", new Set(["b"]));
  expect(sessionFilesFor("topic","a")).not.toBe(a);
  expect(sessionFilesFor("topic","b")).toBe(b);
  forgetEditors("topic");
  expect(sessionFilesFor("topic","b")).not.toBe(b);
  forgetEditors("other");
  forgetEditors("topic");
});

it("会话切换时合并在途读取，迟到结果不覆盖其他会话或回填已回收的正文", async () => {
  const a = sessionFilesFor("slow","a");
  const b = sessionFilesFor("slow","b");
  const file = "same.md";
  let release!: (doc: object) => void;
  const request = vi.fn().mockImplementationOnce(() => new Promise(resolve => {release = resolve;}))
    .mockResolvedValue({kind:"markdown",content:"new",hash:"2"});
  vi.stubGlobal("window", {dashbear:{readTopicFile:request}});
  a.retainContent();
  const tab = a.open(file);
  tab.previewTop = 350;
  const pending = a.read("slow", tab);
  await a.read("slow",tab);
  b.retainContent();
  await b.read("slow",b.open(file));
  expect(request).toHaveBeenCalledTimes(2);
  for (let i = 0; i < 5; i++) sessionFilesFor("slow",String(i)).retainContent();
  release({kind:"markdown",content:"old",hash:"1"});
  await pending;
  expect(b.tabs[0]?.text).toBe("new");
  expect(a.tabs[0]).toMatchObject({previewTop:350,text:""});
  expect(a.tabs[0]?.loading).toBeFalsy();
  forgetEditors("slow");
});

it("打开深层文件时自动登记所有父目录以便目录树展开定位", () => {
  const group = new FileEditors();
  group.open("reports/2026-12-24-rdma-800g-guideline-breakdown.md");
  expect(group.expanded.has("reports/")).toBe(true);
  group.open("./reports/bundle-a/assets/fig1.png");
  expect(group.expanded.has("reports/bundle-a/")).toBe(true);
  expect(group.expanded.has("reports/bundle-a/assets/")).toBe(true);
  group.open("notes\\sub\\a.md");
  expect(group.expanded.has("notes/")).toBe(true);
  expect(group.expanded.has("notes/sub/")).toBe(true);
});

it("侧栏快照与编辑器标签/展开目录/阅读模式可跨重启完整恢复", () => {
  const store = new Map<string, string>();
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
    },
  });
  _resetSessionPaneCacheForTests();
  _resetFileEditorsCacheForTests();

  patchSessionPaneSnapshot("t1", "s1", {
    openTabs: ["tasks", "files"],
    tab: "files",
    bottomTab: "tasks",
    splitRatio: 0.6,
    filePath: "reports/2026-12-24-demo.md",
    fileTreeOpen: false,
    selectedRunId: "run_1",
    runTab: "doc",
    runDocPath: "notes.md",
    shellId: "pty_old",
  });
  const eds = sessionEditableFilesFor("t1", "s1");
  const tab = eds.open("reports/2026-12-24-demo.md", true);
  tab.mode = "edit";
  tab.previewTop = 240;
  tab.scrollTop = 180;
  tab.scrollLeft = 24;
  tab.pdfPage = 5;
  tab.pdfScrollTop = 1420;
  tab.pdfZoom = 1.35;
  tab.docxScrollTop = 640;
  tab.docxZoom = 1.15;
  eds.width = 280;
  eds.treeOpen = false;
  eds.treeFilter = "rdma";
  eds.changed();

  // Simulate full restart (clear RAM caches, keep localStorage)
  forgetEditors("t1");
  _resetSessionPaneCacheForTests();
  _resetFileEditorsCacheForTests();

  const restoredSnap = getSessionPaneSnapshot("t1", "s1");
  expect(restoredSnap).toMatchObject({
    openTabs: ["tasks", "files"],
    tab: "files",
    bottomTab: "tasks",
    splitRatio: 0.6,
    filePath: "reports/2026-12-24-demo.md",
    fileTreeOpen: false,
    selectedRunId: "run_1",
    runTab: "doc",
    runDocPath: "notes.md",
    shellId: null,
  });

  const restoredEds = sessionEditableFilesFor("t1", "s1");
  expect(restoredEds.width).toBe(280);
  expect(restoredEds.treeOpen).toBe(false);
  expect(restoredEds.treeFilter).toBe("rdma");
  expect(restoredEds.expanded.has("reports/")).toBe(true);
  expect(restoredEds.tabs[0]).toMatchObject({
    path: "reports/2026-12-24-demo.md",
    pinned: true,
    mode: "edit",
    previewTop: 240,
    scrollTop: 180,
    scrollLeft: 24,
    pdfPage: 5,
    pdfScrollTop: 1420,
    pdfZoom: 1.35,
    docxScrollTop: 640,
    docxZoom: 1.15,
  });

  // Older Markdown editor layouts used their own split mode, independent of the workspace split.
  const legacy = JSON.parse(store.get("dashbear.fileEditors.v1")!);
  legacy["session:t1:s1"].tabs[0].mode = "split";
  store.set("dashbear.fileEditors.v1", JSON.stringify(legacy));
  forgetEditors("t1");
  _resetFileEditorsCacheForTests();
  expect(sessionEditableFilesFor("t1", "s1").tabs[0]?.mode).toBe("preview");
  expect(getSessionPaneSnapshot("t1", "s1").bottomTab).toBe("tasks");

  forgetEditors("t1");
  _resetSessionPaneCacheForTests();
  _resetFileEditorsCacheForTests();
});

it("支持拖拽调整标签顺序并保留持久化顺序", () => {
  const store = new Map<string, string>();
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
    },
  });
  _resetFileEditorsCacheForTests();
  const group = editorsFor("drag-topic");
  group.open("a.md", true);
  group.open("b.md", true);
  group.open("c.md", true);
  group.moveTab(2, 0);
  expect(group.tabs.map(t => t.path)).toEqual(["c.md", "a.md", "b.md"]);
  group.moveTab(0, 1);
  expect(group.tabs.map(t => t.path)).toEqual(["a.md", "c.md", "b.md"]);
  group.moveTab(-1, 1);
  group.moveTab(0, 9);
  expect(group.tabs.map(t => t.path)).toEqual(["a.md", "c.md", "b.md"]);

  forgetEditors("drag-topic");
  _resetFileEditorsCacheForTests();
  expect(editorsFor("drag-topic").tabs.map(t => t.path)).toEqual(["a.md", "c.md", "b.md"]);
  forgetEditors("drag-topic");
  _resetFileEditorsCacheForTests();
});
