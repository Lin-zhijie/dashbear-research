import { describe, expect, it } from "vitest";
import {
  buildTopicIndex, categoryCandidates, categoryNameError, moveTopic, parseTopicLibrary, pinnedFirst, reorderVisible,
  saveCategory, searchTopics, toggleCategoryPin, topicResults, UNCATEGORIZED, type TopicCategory,
} from "../desktop/renderer-src/topic-library.js";

const topics = [
  { id: "a", title: "Topic 10", goal: "低延迟", workspaceRoot: "D:/Research/Network" },
  { id: "b", title: "Topic 2", goal: "", workspaceRoot: "D:/Notes" },
  { id: "c", title: "Topic 1", goal: "整理文献", workspaceRoot: "D:/Files" },
].map(t => ({ ...t, status: "active", version: 1 }));
const categories: TopicCategory[] = [
  { id: "work", name: "论文研究", topicIds: ["a"] },
  { id: "misc", name: "Tools", topicIds: ["b"] },
];

describe("personal topic library", () => {
  it("reorders visible slots without moving hidden rows or crossing a pin boundary", () => {
    const ids = ["pin", "a", "hidden", "b", "c"];
    const visible = ["pin", "a", "b", "c"];
    const move = (from: string, to: string) =>
      reorderVisible(ids, id => id, visible, new Set(["pin"]), from, to);
    expect(move("c", "a")).toEqual(["pin", "c", "hidden", "a", "b"]);
    expect(move("a", "c")).toEqual(["pin", "b", "hidden", "c", "a"]);
    expect(move("pin", "b")).toBe(ids);
    expect(move("b", "pin")).toBe(ids);
    expect(move("hidden", "b")).toBe(ids);
    expect(move("b", "missing")).toBe(ids);
    expect(move("c", "c")).toBe(ids);
    expect(reorderVisible(ids, id => id, visible, new Set(["a", "b"]), "a", "b"))
      .toEqual(["pin", "b", "hidden", "a", "c"]);
  });

  it("restores a custom order across views, independent of the active sort and later registrations", () => {
    const library = parseTopicLibrary(JSON.stringify({ categories, sort: "manual", manualOrder: ["b", "b", 2, "gone", "a"] }));
    expect(library.manualOrder).toEqual(["b", "gone", "a"]);
    const order = (view: "list" | "grid", pinned: string[]) =>
      buildTopicIndex(topics, { ...library, view }, pinned).map(e => e.topic.id);
    expect(order("list", [])).toEqual(["b", "a", "c"]);
    expect(order("grid", ["c"])).toEqual(["c", "b", "a"]);
    expect(parseTopicLibrary(JSON.stringify({ ...library, sort: "name" })).manualOrder).toEqual(library.manualOrder);
    expect(parseTopicLibrary('{"sort":"manual","manualOrder":{}}').sort).toBe("default");
  });

  it("keeps membership and category pins across a rename, reorder, unpin and restart", () => {
    const swapped = reorderVisible(categories, c => c.id, ["work", "misc"], new Set(), "work", "misc");
    const renamed = saveCategory(toggleCategoryPin(swapped, "work"), { id: "work", name: "论文", topicIds: ["a"] });
    const restored = parseTopicLibrary(JSON.stringify({ categories: renamed }));
    expect(pinnedFirst(restored.categories)[0]).toEqual({ id: "work", name: "论文", pinned: true, topicIds: ["a"] });
    expect(pinnedFirst(toggleCategoryPin(restored.categories, "work")).map(c => c.id)).toEqual(["misc", "work"]);
  });

  it("starts with a list and restores display preferences independently of a topic snapshot", () => {
    for (const raw of [null, "invalid", "null", "{}"]) {
      expect(parseTopicLibrary(raw)).toEqual({ categories: [], sort: "default", view: "list" });
    }
    const library = { categories, sort: "name", view: "grid" } as const;
    expect(parseTopicLibrary(JSON.stringify(library))).toEqual(library);
    const saved = parseTopicLibrary(JSON.stringify({ categories: [
      ...categories, null, { id: "misc", name: "Same ID" }, { id: "extra", name: "  More ", topicIds: ["c", "a", "c", 9] },
    ] }));
    expect(saved.categories).toEqual([...categories, { id: "extra", name: "More", topicIds: ["c"] }]);
    expect(buildTopicIndex([], saved, [])).toEqual([]);
    expect(buildTopicIndex(topics, saved, [])[0]?.category?.id).toBe("work");
  });

  it("rejects reserved or duplicate names, but permits editing a category in place", () => {
    for (const name of ["   ", "全部", "未分类", "全部课题", "TOOLs ", "词".repeat(21)]) {
      expect(categoryNameError(categories, name)).toBeTruthy();
    }
    expect(categoryNameError(categories, "tools", "misc")).toBe("");
  });

  it("limits bulk selection to unassigned topics and the category's own members", () => {
    const entries = buildTopicIndex(topics, { categories, view: "list", sort: "default" }, ["b"]);
    const candidates = categoryCandidates(entries);
    expect(candidates.map(e => e.topic.id)).toEqual(["c"]);
    expect(searchTopics(candidates, "Tools")).toEqual([]);
    expect(searchTopics(candidates, "文献")).toEqual(candidates);
    expect(categoryCandidates(entries, "work").map(e => e.topic.id)).toEqual(["a", "c"]);
    const saved = saveCategory(categories, { id: "new", name: "新建", topicIds: ["a", "b", "c"] });
    expect(saved).toEqual([...categories, { id: "new", name: "新建", topicIds: ["c"] }]);
    expect(categoryCandidates(buildTopicIndex(topics, { ...parseTopicLibrary(null), categories: saved }, []))).toEqual([]);
  });

  it("does not take another category's members on save, but allows explicit single-topic moves", () => {
    const saved = saveCategory(categories, { id: "work", name: "  写作 ", topicIds: ["b", "c", "b"] });
    expect(saved).toEqual([
      { id: "work", name: "写作", topicIds: ["c"] },
      { id: "misc", name: "Tools", topicIds: ["b"] },
    ]);
    expect(categories[0]?.topicIds).toEqual(["a"]);
    const added = saveCategory(saved, { id: "new", name: "新建", topicIds: [] });
    const moved = moveTopic(added, "c", "new");
    expect(moved.map(c => c.topicIds)).toEqual([[], ["b"], ["c"]]);
    expect(moveTopic(moved, "c", "unknown")).toBe(moved);
    expect(moveTopic(moved, "c", UNCATEGORIZED)).toEqual(moveTopic(added, "c", UNCATEGORIZED));
    const afterDelete = buildTopicIndex(topics, { ...parseTopicLibrary(null), categories: moved.slice(2) }, []);
    expect(topicResults(afterDelete, "", UNCATEGORIZED).visible.map(e => e.topic.id)).toEqual(["a", "b"]);
  });

  it("shares the same search across the global switcher and scoped results without duplicating pinned topics", () => {
    const entries = buildTopicIndex(topics, { categories, view: "grid", sort: "name" }, ["a"]);
    expect(entries.map(e => e.topic.id)).toEqual(["a", "c", "b"]);
    expect(topics[0]?.id).toBe("a");
    for (const q of ["低延迟", " NetWork ", "论文研究", "TOPIC 10"]) {
      const results = topicResults(entries, q, "misc");
      expect(results.visible).toEqual([]);
      expect(results.total).toBe(1);
      expect(results.counts.get("work")).toBe(1);
      expect(searchTopics(entries, q)[0]?.topic.id).toBe("a");
    }
    expect(topicResults(entries, "未分类", null).visible.map(e => e.topic.id)).toEqual(["c"]);
    expect(topicResults(entries, "", null).visible).toEqual(entries);
  });
});
