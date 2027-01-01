import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  _resetSessionPaneCacheForTests as restart,
  closePaneTab, isPluginTab,
  getSessionPaneSnapshot as read,
  movePaneTab,
  openPaneTab,
  patchSessionPaneSnapshot as patch,
  type ArtifactTabItem,
  type PaneLayout,
} from "../desktop/renderer-src/views/sessions/session-pane-bus.js";

const v1 = "dashbear.sessionPane.snapshots.v1";
const v2 = "dashbear.sessionPane.snapshots.v2";
const store = new Map<string, string>();
const empty: PaneLayout = { openTabs: [], tab: null, bottomTab: null };
const split: PaneLayout = { openTabs: ["files", "git", "tasks"], tab: "git", bottomTab: "files" };

function artifact(id: string): ArtifactTabItem {
  return { id, pluginId: "demo", pluginName: "Demo", objectKind: "doc",
    preview: { kind: "pdf", title: id, path: id + ".pdf" } };
}

beforeEach(() => {
  store.clear();
  restart();
  vi.stubGlobal("window", { localStorage: {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value),
  } });
});

afterEach(() => {
  restart();
  vi.unstubAllGlobals();
});

it("打开去重，链接定位下栏不交换，移位不切换上下栏", () => {
  expect(openPaneTab(empty, "reports")).toEqual({ openTabs: ["reports"], tab: "reports", bottomTab: null });
  expect(openPaneTab(split, "files")).toBe(split);
  expect(openPaneTab(split, "tasks")).toEqual({ ...split, tab: "tasks" });
  const moved = movePaneTab(split, "files", 2);
  expect(moved).toEqual({ ...split, openTabs: ["git", "tasks", "files"] });
  expect(movePaneTab(moved, "files", -1)).toEqual(split);
  expect(movePaneTab(split, "terminal", 0)).toBe(split);
  expect(split.openTabs).toEqual(["files", "git", "tasks"]);
});

it("关闭上栏提升下栏，关闭下栏保留上栏，单栏依次选右邻、左邻、空", () => {
  expect(closePaneTab(split, "git")).toEqual({ openTabs: ["files", "tasks"], tab: "files", bottomTab: null });
  expect(closePaneTab(split, "files")).toEqual({ openTabs: ["git", "tasks"], tab: "git", bottomTab: null });
  expect(closePaneTab(split, "tasks")).toEqual({ ...split, openTabs: ["files", "git"] });
  const right = closePaneTab({ ...split, bottomTab: null }, "git");
  expect(right.tab).toBe("tasks");
  const left = closePaneTab(right, "tasks");
  expect(left.tab).toBe("files");
  expect(closePaneTab(left, "files")).toEqual(empty);
});

it("旧概览快照保留分栏和原有文件位置，丢弃嵌套的任务阅读器", () => {
  store.set(v2, JSON.stringify({
    ["t\0detail"]: { openTabs: ["board", "files"], tab: "files", bottomTab: "board", filePath: "notes.md",
      selectedRunId: "run_old", runTab: "doc", runDocPath: "artifacts/book.md" },
  }));
  const restored = read("t", "detail");
  expect(restored).toMatchObject({ openTabs: ["board", "files"], tab: "files", bottomTab: "board", filePath: "notes.md" });
  for (const field of ["selectedRunId", "runTab", "runDocPath"]) expect(restored).not.toHaveProperty(field);
});

it("v1 只迁移有内容的布局，保存空列表后不再从旧键复活", () => {
  const old = JSON.stringify({
    ["t\0default"]: { tab: "board", filePath: "old.md" },
    ["t\0run"]: { tab: "board", selectedRunId: "r", runDocPath: "doc.md" },
    ["t\0split"]: { tab: "files", bottomTab: "terminal", artifacts: [artifact("a"), artifact("a")], shellId: "old" },
    ["t\0gone"]: { tab: "artifact:lost", bottomTab: "tasks" },
  });
  store.set(v1, old);
  expect(read("t", "default")).toMatchObject({ ...empty, filePath: "old.md" });
  expect(read("t", "run")).toMatchObject({ openTabs: ["board"], tab: "board" });
  expect(read("t", "split")).toMatchObject({ openTabs: ["files", "terminal", "artifact:a"], tab: "files", bottomTab: "terminal", shellId: null });
  expect(read("t", "gone")).toMatchObject({ openTabs: ["tasks"], tab: "tasks", bottomTab: null });
  patch("t", "split", empty);
  expect(store.get(v1)).toBe(old);
  restart();
  expect(read("t", "split")).toMatchObject({ ...empty, artifacts: [] });
  expect(read("t", "run")).not.toHaveProperty("selectedRunId");
});

it("v2 剔除未知标签、重复项和失效预览，空列表不会回退到概览", () => {
  store.set(v2, JSON.stringify({
    ["a\0s"]: { openTabs: ["unknown", "git", "artifact:x", "git", "terminal"], tab: "board", bottomTab: "git",
      artifacts: [{ ...artifact("x"), preview: { kind: "unknown" } }] },
    ["b\0s"]: { openTabs: [], tab: "board", bottomTab: "files", artifacts: [artifact("a")] },
  }));
  expect(read("a", "s")).toMatchObject({ openTabs: ["git", "terminal"], tab: "git", bottomTab: null, artifacts: [] });
  expect(read("b", "s")).toMatchObject({ ...empty, artifacts: [] });
});

it("冷启动仅保留 12 个预览，优先上下栏，保留原排序，丢弃旧终端连接", () => {
  const artifacts = Array.from({ length: 14 }, (_, i) => artifact(String(i)));
  const openTabs = artifacts.map(item => `artifact:${item.id}` as const).reverse();
  const snapshot = patch("t", "s", { openTabs, artifacts, tab: "artifact:0", bottomTab: "artifact:1", shellId: "pty" });
  expect(read("t", "s")).toBe(snapshot);
  expect(snapshot.artifacts).toHaveLength(14);
  expect(snapshot.shellId).toBe("pty");
  expect(store.get(v2)).not.toContain("pty");
  restart();
  const restored = read("t", "s");
  expect(restored).toMatchObject({ tab: "artifact:0", bottomTab: "artifact:1", shellId: null });
  expect(restored.artifacts).toHaveLength(12);
  expect(restored.openTabs).toEqual(openTabs.filter(id => id !== "artifact:2" && id !== "artifact:3"));
});

it("只持久化最近修改的 60 组，读取空会话不挤占限额", () => {
  for (let i = 0; i < 60; i++) patch("t", String(i), split);
  patch("t", "0", { splitRatio: 0.4 });
  read("t", "new");
  patch("t", "60", split);
  restart();
  expect(Object.keys(JSON.parse(store.get(v2)!))).toHaveLength(60);
  expect(read("t", "0")).toMatchObject({ ...split, splitRatio: 0.4 });
  expect(read("t", "1")).toMatchObject(empty);
  expect(read("t", "2")).toMatchObject(split);
});

it("写入失败后内存仍可操作，原记录保持可读", () => {
  patch("t", "s", split);
  vi.spyOn(window.localStorage, "setItem").mockImplementation(() => { throw new Error("quota"); });
  patch("t", "s", empty);
  expect(read("t", "s")).toMatchObject(empty);
  restart();
  expect(read("t", "s")).toMatchObject(split);
});

it("大段 Markdown 只保存可重新读取的路径，损坏的快照回到空列表", () => {
  const markdown = "a".repeat(16_385);
  patch("t", "s", {
    openTabs: ["artifact:inline", "artifact:file"],
    tab: "artifact:inline",
    artifacts: [
      { ...artifact("inline"), preview: { kind: "markdown", title: "inline", markdown } },
      { ...artifact("file"), preview: { kind: "markdown", title: "file", path: "doc.md", markdown } },
    ],
  });
  expect(store.get(v2)).not.toContain(markdown);
  restart();
  expect(read("t", "s")).toMatchObject({
    openTabs: ["artifact:file"], tab: "artifact:file", artifacts: [{ preview: { path: "doc.md" } }],
  });
  store.set(v2, "{");
  restart();
  expect(read("t", "s")).toMatchObject(empty);
});

it("任意插件的旧检视器都不能占用标签或下半区，正常分栏仍可恢复", () => {
  for (const id of ["atlas", "sample-tool"]) {
    const tool = "plugin:" + id, detail = "inspector:" + id;
    const openTabs = ["files", tool, detail, "plugin:../../x", "inspector:"];
    expect(isPluginTab(detail)).toBe(false);
    store.set(v2, JSON.stringify({
      ["a\0s"]: { openTabs, tab: "files", bottomTab: detail },
      ["a\0reverse"]: { openTabs, tab: detail, bottomTab: tool },
      ["a\0detached"]: { openTabs, tab: "files", bottomTab: tool },
      ["a\0only"]: { openTabs: [detail], tab: detail },
      ["a\0manual"]: { openTabs, tab: tool, bottomTab: "files" },
    }));
    restart();
    expect(read("a", "s")).toMatchObject({ openTabs: ["files", tool], tab: "files", bottomTab: null });
    expect(read("a", "reverse")).toMatchObject({ openTabs: ["files", tool], tab: tool, bottomTab: null });
    expect(read("a", "detached")).toMatchObject({ tab: "files", bottomTab: null });
    expect(read("a", "only")).toMatchObject({ openTabs: [tool], tab: tool, bottomTab: null });
    expect(read("a", "manual")).toMatchObject({ openTabs: ["files", tool], tab: tool, bottomTab: "files" });
    expect(read("b", "s")).toMatchObject(empty);
  }
});
