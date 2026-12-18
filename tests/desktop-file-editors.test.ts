import { afterEach, expect, it, vi } from "vitest";
import { dirty, FileEditors, editorsFor, forgetEditors, pruneSessionFiles, sessionFilesFor } from "../desktop/renderer-src/views/file-editors.js";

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
