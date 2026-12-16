import { describe, expect, it } from "vitest";
import {
  activateTab,
  closeTab,
  emptyTabsState,
  moveTab,
  openTab,
  orderTopicsForList,
  parsePinnedTopics,
  parseTabsState,
  reconcileTabs,
  serializeTabsState,
  togglePinned,
  type TopicTabsState,
} from "../desktop/renderer-src/topic-tabs.js";

const state = (open: string[], active: string | null): TopicTabsState => ({ open, active });

describe("课题页签：打开与激活", () => {
  it("点一个课题开一个页签：追加到末尾并设为当前页签", () => {
    expect(openTab(state(["a"], "a"), "b")).toEqual({ open: ["a", "b"], active: "b" });
  });

  it("已打开的课题不重复开页签、不改顺序，只激活", () => {
    expect(openTab(state(["a", "b", "c"], "a"), "b")).toEqual({ open: ["a", "b", "c"], active: "b" });
  });

  it("从空状态打开第一个页签", () => {
    expect(openTab(emptyTabsState(), "a")).toEqual({ open: ["a"], active: "a" });
  });

  it("激活只对已打开页签生效", () => {
    expect(activateTab(state(["a", "b"], "a"), "c")).toEqual({ open: ["a", "b"], active: "a" });
    expect(activateTab(state(["a", "b"], "a"), "b")).toEqual({ open: ["a", "b"], active: "b" });
    const alreadyActive = state(["a", "b"], "b");
    expect(activateTab(alreadyActive, "b")).toBe(alreadyActive);
  });
});

describe("课题页签：关闭", () => {
  it("关闭非当前页签不影响当前页签", () => {
    expect(closeTab(state(["a", "b", "c"], "a"), "c")).toEqual({ open: ["a", "b"], active: "a" });
  });

  it("关闭当前页签时激活右侧相邻页签", () => {
    expect(closeTab(state(["a", "b", "c"], "b"), "b")).toEqual({ open: ["a", "c"], active: "c" });
  });

  it("右侧没有页签时激活左侧相邻页签", () => {
    expect(closeTab(state(["a", "b", "c"], "c"), "c")).toEqual({ open: ["a", "b"], active: "b" });
  });

  it("关闭最后一个页签后回到全部课题页面", () => {
    expect(closeTab(state(["a"], "a"), "a")).toEqual({ open: [], active: null });
  });

  it("关闭未打开的页签保持原状", () => {
    const current = state(["a"], "a");
    expect(closeTab(current, "zzz")).toBe(current);
  });
});

describe("课题页签：拖拽排序", () => {
  it("把页签移动到目标位置且不改变当前页签", () => {
    expect(moveTab(state(["a", "b", "c"], "a"), 0, 2)).toEqual({ open: ["b", "c", "a"], active: "a" });
    expect(moveTab(state(["a", "b", "c"], "c"), 2, 0)).toEqual({ open: ["c", "a", "b"], active: "c" });
  });

  it("越界、原地或非法索引保持原状", () => {
    const current = state(["a", "b"], "a");
    expect(moveTab(current, 1, 1)).toBe(current);
    expect(moveTab(current, -1, 0)).toBe(current);
    expect(moveTab(current, 0, 5)).toBe(current);
    expect(moveTab(current, 0.5, 1)).toBe(current);
  });
});

describe("课题页签：持久化与恢复", () => {
  it("序列化后可原样解析（下次启动打开什么不变）", () => {
    const saved = serializeTabsState(state(["a", "b"], "b"));
    expect(parseTabsState(JSON.parse(saved), ["a", "b", "c"])).toEqual({ open: ["a", "b"], active: "b" });
  });

  it("没有记录或记录损坏时返回 null，交给调用方决定迁移或空状态", () => {
    expect(parseTabsState(null, ["a"])).toBeNull();
    expect(parseTabsState(undefined, ["a"])).toBeNull();
    expect(parseTabsState("oops", ["a"])).toBeNull();
    expect(parseTabsState({ active: "a" }, ["a"])).toBeNull();
  });

  it("保存为空表示没有打开任何页签（默认显示全部课题页面）", () => {
    expect(parseTabsState({ open: [], active: null }, ["a"])).toEqual({ open: [], active: null });
  });

  it("恢复时剔除已不存在的课题、去掉重复项，并保证当前页签有效", () => {
    expect(parseTabsState({ open: ["a", "gone", "a", "b"], active: "gone" }, ["a", "b"])).toEqual({
      open: ["a", "b"],
      active: null,
    });
    expect(parseTabsState({ open: ["a", "b"], active: "zzz" }, ["a", "b"])).toEqual({
      open: ["a", "b"],
      active: null,
    });
  });

  it("课题列表变化后剔除失效页签；无变化时保持同一引用", () => {
    expect(reconcileTabs(state(["a", "gone"], "gone"), ["a"])).toEqual({ open: ["a"], active: null });
    const current = state(["a", "b"], "b");
    expect(reconcileTabs(current, ["a", "b", "c"])).toBe(current);
  });
});

describe("课题置顶", () => {
  it("置顶开关：未置顶则加入，已置顶则移除", () => {
    expect(togglePinned([], "a")).toEqual(["a"]);
    expect(togglePinned(["a", "b"], "a")).toEqual(["b"]);
  });

  it("全部课题页面：置顶课题排在最前，组内保持原有顺序", () => {
    const topics = [{ id: "a" }, { id: "b" }, { id: "c" }];
    expect(orderTopicsForList(topics, ["c"])).toEqual([{ id: "c" }, { id: "a" }, { id: "b" }]);
    expect(orderTopicsForList(topics, [])).toEqual(topics);
  });

  it("解析置顶记录：去重、过滤非字符串与已不存在课题", () => {
    expect(parsePinnedTopics(["a", "a", 1, null, "b"], ["a"])).toEqual(["a"]);
    expect(parsePinnedTopics("nope")).toEqual([]);
  });
});
