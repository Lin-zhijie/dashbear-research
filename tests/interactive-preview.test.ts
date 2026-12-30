import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { changeFromGuest, checkHtml, htmlFile, previewKey } from "../desktop/renderer-src/views/interactive/preview.js";
import { FileEditors, dirty } from "../desktop/renderer-src/views/file-editors.js";
import { describePosition, PaneLocations } from "../desktop/renderer-src/views/sessions/PaneLocation.js";
import {
  _resetSessionPaneCacheForTests, getSessionPaneSnapshot, patchSessionPaneSnapshot,
} from "../desktop/renderer-src/views/sessions/session-pane-bus.js";

const { readTopicFile, readRunDocument } = createRequire(import.meta.url)("../desktop/lib/run-documents.cjs");
const preview = { topicId: "topic", sessionId: "session", messageId: "answer", index: 1,
  title: "不可投递的标题", html: "<script>example()</script>" };

afterEach(() => { vi.unstubAllGlobals(); _resetSessionPaneCacheForTests(); });

it("按 UTF-8 字节限额和完整文件判定，不能把非 HTML 或二进制当成交互文档", async () => {
  expect(htmlFile("A.HTM")).toBe(true);
  expect(htmlFile("x.html.md")).toBe(false);
  expect(htmlFile("xhtml")).toBe(false);
  expect(checkHtml("x".repeat(1048576), true)).toBe("");
  expect(checkHtml("测".repeat(350000), true)).toContain("1 MiB");
  expect(checkHtml("\0")).not.toBe("");
  expect(checkHtml("x".repeat(8388609))).toContain("8 MiB");
  const dir = await mkdtemp(path.join(tmpdir(), "dashbear-file-html-"));
  try {
    const content = "<button>" + "a".repeat(600000) + "</button>";
    for (const name of ["demo.html", "DEMO.HTM"]) {
      await writeFile(path.join(dir, name), content);
      expect(await readTopicFile(dir, name)).toMatchObject({ kind: "code", content, truncated: false });
      expect(await readRunDocument(dir, name, false)).toMatchObject({ kind: "code", content, truncated: false });
    }
    await writeFile(path.join(dir, "large.html"), "b".repeat(8388609));
    await writeFile(path.join(dir, "invalid.html"), Buffer.from([0xff, 0]));
    for (const read of [readTopicFile, readRunDocument]) {
      expect(await read(dir, "large.html", false)).toMatchObject({ truncated: true });
      expect(await read(dir, "invalid.html", false)).toMatchObject({ kind: "binary" });
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});

it("切换源码和预览沿用同一份编辑草稿", () => {
  const files = new FileEditors();
  const tab = files.open("demo.HTML", true);
  expect(tab.mode).toBe("preview");
  tab.doc = { relativePath: tab.path, kind: "code", hash: "before", content: "before" };
  tab.mode = "edit";
  files.edit(tab, "<button>edited</button>");
  tab.mode = "preview";
  expect(files.open("demo.HTML").text).toBe("<button>edited</button>");
  expect(dirty(tab)).toBe(true);
  expect(files.open("script.js").mode).toBe("edit");
});

it("迟到的 HTML 读取不能替换当前页面，多次打开同一在读文件只读一次", async () => {
  const files = new FileEditors();
  let release!: (doc: object) => void;
  const read = vi.fn().mockImplementationOnce(() => new Promise(resolve => { release = resolve; }))
    .mockResolvedValue({ kind: "code", content: "<p>new</p>", hash: "new" });
  vi.stubGlobal("window", { dashbear: { readTopicFile: read } });
  const first = files.open("one/demo.html");
  const pending = files.read("t", first);
  await files.read("t", files.open("one/demo.html"));
  const current = files.open("two/demo.html");
  await files.read("t", current);
  release({ kind: "code", content: "<script>old()</script>", hash: "old" });
  await pending;
  expect(read).toHaveBeenCalledTimes(2);
  expect(files.tabs).toEqual([current]);
  expect(current.text).toBe("<p>new</p>");
  expect(first.doc).toBeUndefined();
});

it("预览进程只能报告有限高度和选择摘要，不能决定会话、草稿或投递", () => {
  expect(changeFromGuest({ selection: " A\u202e ", height: 8844, sessionId: "fake", status: "ready", submit: true }))
    .toEqual({ selection: "A", height: 640 });
  expect(changeFromGuest({ selection: "x".repeat(2001), height: Infinity })).toEqual({});
  expect(changeFromGuest({ selection: { secret: true }, height: -1 })).toEqual({ height: 64 });
  expect(changeFromGuest(null)).toEqual({});
});

it("按消息和组件隔离，关闭程序后保留文件栏但不从本地缓存执行 HTML", () => {
  const keys = [preview, { ...preview, index: 0 }, { ...preview, topicId: "B" },
    { ...preview, sessionId: "B" }, { ...preview, messageId: "B" }].map(previewKey);
  expect(new Set(keys).size).toBe(5);
  const values = new Map<string, string>();
  vi.stubGlobal("window", { localStorage: {
    setItem: (k: string, v: string) => values.set(k, v), getItem: (k: string) => values.get(k) ?? null,
  } });
  patchSessionPaneSnapshot("topic", "session", {
    tab: "interactive", openTabs: ["interactive", "files"], bottomTab: "files", interactive: preview,
  });
  expect(getSessionPaneSnapshot("topic", "session").interactive).toEqual(preview);
  expect(getSessionPaneSnapshot("topic", "other").interactive).toBeUndefined();
  expect(getSessionPaneSnapshot("other", "session").interactive).toBeUndefined();
  expect([...values.values()].join("")).not.toMatch(/example|<script>|interactive/);
  _resetSessionPaneCacheForTests();
  expect(getSessionPaneSnapshot("topic", "session")).toMatchObject({ openTabs: ["files"], tab: "files", bottomTab: null });
});

it("上下对照只携带宿主确认的定位信息，发问快照不跟随后续操作", () => {
  const locations = new PaneLocations();
  const pointer = describePosition("interactive", { key: "answer · 组件 2", title: "private", path: "a.html", anchor: "上海" });
  expect(pointer).toBe("交互预览 · answer · 组件 2");
  const hide = locations.show(preview, { top: "files", bottom: "interactive" });
  locations.publish("topic", "interactive", pointer);
  locations.focus(preview, "interactive");
  const frozen = locations.read(preview);
  expect(frozen).toContain("下（当前）交互预览 · answer · 组件 2");
  expect(locations.read({ ...preview, sessionId: "another" })).toBeUndefined();
  hide();
  expect(locations.read(preview)).toBeUndefined();
  expect(frozen).toContain("answer");
});
