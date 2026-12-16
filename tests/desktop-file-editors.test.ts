import { afterEach, expect, it, vi } from "vitest";
import { dirty, FileEditors } from "../desktop/renderer-src/views/file-editors.js";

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
