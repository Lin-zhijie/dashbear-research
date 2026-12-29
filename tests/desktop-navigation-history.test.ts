import { describe, expect, it } from "vitest";
import {
  canGoBack,
  canGoForward,
  createHistoryState,
  currentHistoryEntry,
  locationsEqual,
  NavigationTriggerDeduplicator,
  pruneHistory,
  pushHistory,
  replaceHistory,
  stepHistory,
  type NavLocation,
} from "../desktop/renderer-src/navigation-history.js";

const topicAOverview: NavLocation = { kind: "topic", topicId: "top_a", module: "overview" };
const topicATasksRun1: NavLocation = {
  kind: "topic",
  topicId: "top_a",
  module: "tasks",
  tasks: { queue: "active", runId: "run_1", docPath: "README.md", detailTab: "files" },
};
const topicATasksRun1Doc: NavLocation = {
  kind: "topic",
  topicId: "top_a",
  module: "tasks",
  tasks: { queue: "active", runId: "run_1", docPath: "docs/notes.md", detailTab: "files" },
};
const topicAPluginCatalog: NavLocation = {
  kind: "topic",
  topicId: "top_a",
  module: "plugin:demo",
  pluginState: { view: "catalog", selectedKey: null, selectedBriefingSlug: null },
};
const topicAPluginPaper: NavLocation = {
  kind: "topic",
  topicId: "top_a",
  module: "plugin:demo",
  pluginState: { view: "browse", selectedKey: "arxiv-2601.10001", selectedBriefingSlug: null },
};
const topicBTasks: NavLocation = { kind: "topic", topicId: "top_b", module: "tasks" };
const globalPlugins: NavLocation = { kind: "global", view: "plugins" };
const globalKernel: NavLocation = { kind: "global", view: "kernel" };

describe("desktop navigation history", () => {
  it("pushes, deduplicates consecutive locations, steps back/forward, and truncates forward stack", () => {
    let state = createHistoryState<NavLocation>();
    expect(canGoBack(state)).toBe(false);
    expect(canGoForward(state)).toBe(false);
    expect(currentHistoryEntry(state)).toBeNull();

    state = replaceHistory(state, topicATasksRun1);
    expect(state.entries).toHaveLength(1);
    expect(canGoBack(state)).toBe(false);

    // Duplicate push is ignored
    state = pushHistory(state, { ...topicATasksRun1, tasks: { ...topicATasksRun1.tasks } });
    expect(state.entries).toHaveLength(1);

    state = pushHistory(state, topicATasksRun1Doc);
    state = pushHistory(state, topicAOverview);
    state = pushHistory(state, globalPlugins);
    expect(state.entries).toHaveLength(4);
    expect(state.index).toBe(3);
    expect(canGoBack(state)).toBe(true);
    expect(canGoForward(state)).toBe(false);

    // Step back twice: globalPlugins -> topicAOverview -> topicATasksRun1Doc
    const back1 = stepHistory(state, "back");
    expect(locationsEqual(back1.target, topicAOverview)).toBe(true);
    const back2 = stepHistory(back1.state, "back");
    expect(locationsEqual(back2.target, topicATasksRun1Doc)).toBe(true);
    expect(canGoBack(back2.state)).toBe(true);
    expect(canGoForward(back2.state)).toBe(true);

    // Step forward once: topicATasksRun1Doc -> topicAOverview
    const fwd1 = stepHistory(back2.state, "forward");
    expect(locationsEqual(fwd1.target, topicAOverview)).toBe(true);

    // Push new route from the middle truncates forward entries (globalPlugins)
    const branched = pushHistory(back2.state, globalKernel);
    expect(branched.entries).toHaveLength(3);
    expect(locationsEqual(currentHistoryEntry(branched), globalKernel)).toBe(true);
    expect(canGoForward(branched)).toBe(false);
  });

  it("skips invalid entries (e.g. disabled plugin) when stepping back and forward", () => {
    let state = createHistoryState<NavLocation>(topicAOverview);
    state = pushHistory(state, topicAPluginCatalog);
    state = pushHistory(state, topicAPluginPaper);
    state = pushHistory(state, globalPlugins);

    const isValid = (loc: NavLocation) =>
      loc.kind !== "topic" || loc.module !== "plugin:demo";

    expect(canGoBack(state, isValid)).toBe(true);
    const back = stepHistory(state, "back", isValid);
    expect(locationsEqual(back.target, topicAOverview)).toBe(true);
    expect(canGoBack(back.state, isValid)).toBe(false);
    expect(canGoForward(back.state, isValid)).toBe(true);

    const fwd = stepHistory(back.state, "forward", isValid);
    expect(locationsEqual(fwd.target, globalPlugins)).toBe(true);
  });

  it("prunes deleted topic entries and collapses newly adjacent duplicates", () => {
    let state = createHistoryState<NavLocation>(topicAOverview);
    state = pushHistory(state, topicBTasks);
    state = pushHistory(state, topicAOverview);
    state = pushHistory(state, globalPlugins);

    const pruned = pruneHistory(
      state,
      entry => entry.kind !== "topic" || entry.topicId !== "top_b",
    );
    expect(pruned.entries).toHaveLength(2);
    expect(locationsEqual(pruned.entries[0], topicAOverview)).toBe(true);
    expect(locationsEqual(pruned.entries[1], globalPlugins)).toBe(true);
    expect(pruned.index).toBe(1);
  });

  it("caps history length to maxEntries", () => {
    let state = createHistoryState<NavLocation>();
    for (let i = 0; i < 12; i += 1) {
      state = pushHistory(
        state,
        { kind: "topic", topicId: `top_${i}`, module: "overview" },
        { maxEntries: 5 },
      );
    }
    expect(state.entries).toHaveLength(5);
    expect(state.index).toBe(4);
    expect((state.entries[0] as Extract<NavLocation, { kind: "topic" }>).topicId).toBe("top_7");
  });
});

describe("NavigationTriggerDeduplicator", () => {
  it("deduplicates paired dom-mouse and ipc-app-command events for a single physical click", () => {
    const dedup = new NavigationTriggerDeduplicator(150);

    // DOM fires first, then Electron app-command 8ms later
    expect(dedup.shouldTrigger("dom-mouse", "back", 1000)).toBe(true);
    expect(dedup.shouldTrigger("ipc-app-command", "back", 1008)).toBe(false);

    // Rapid second physical click 60ms later must trigger again
    expect(dedup.shouldTrigger("dom-mouse", "back", 1060)).toBe(true);
    expect(dedup.shouldTrigger("ipc-app-command", "back", 1066)).toBe(false);

    // Reverse arrival order (IPC first, DOM second)
    expect(dedup.shouldTrigger("ipc-app-command", "forward", 2000)).toBe(true);
    expect(dedup.shouldTrigger("dom-mouse", "forward", 2005)).toBe(false);
  });

  it("never suppresses repeated clicks from the same source (e.g. over PDF iframe) or opposite direction", () => {
    const dedup = new NavigationTriggerDeduplicator(150);

    expect(dedup.shouldTrigger("ipc-app-command", "back", 1000)).toBe(true);
    expect(dedup.shouldTrigger("ipc-app-command", "back", 1050)).toBe(true);
    expect(dedup.shouldTrigger("dom-mouse", "forward", 1070)).toBe(true);
    expect(dedup.shouldTrigger("button", "back", 1080)).toBe(true);
    expect(dedup.shouldTrigger("button", "back", 1090)).toBe(true);
  });
});

it("课题文件页区分目录、文件和课题", () => {
  const file: NavLocation = { kind: "topic", topicId: "top_a", module: "files", filePath: "docs/a.md" };
  expect(locationsEqual(file, { ...file })).toBe(true);
  expect(locationsEqual(file, { ...file, filePath: "docs/" })).toBe(false);
  expect(locationsEqual(file, { ...file, topicId: "top_b" })).toBe(false);
});

describe("工作台链接的历史记录",()=>{
  it("区分会话、消息和材料，不把发起者写入目的页",()=>{
    const chat:NavLocation = {kind:"topic",topicId:"a",module:"sessions",chat:{sessionId:"s1",messageId:"m1"}};
    const paper:NavLocation = {kind:"topic",topicId:"a",module:"plugin:demo",object:{kind:"paper",key:"p"}};
    expect(locationsEqual(chat,{...chat,chat:{sessionId:"s1",messageId:"m2"}})).toBe(false);
    expect(locationsEqual(chat,{...chat,chat:{sessionId:"s2",messageId:"m1"}})).toBe(false);
    expect(locationsEqual(paper,{...paper,object:{kind:"paper",key:"q"}})).toBe(false);
    const state = pushHistory(pushHistory(createHistoryState(),chat),paper);
    const back = stepHistory(state,"back",()=>true);
    expect(back.target).toEqual(chat);
    expect(stepHistory(back.state,"forward",()=>true).target).toEqual(paper);
  });
});


it("展开完整插件后可后退到同一会话里的预览，前进仍定位到原对象", () => {
  const preview: NavLocation = {
    kind: "topic", topicId: "top_a", module: "sessions", preview: { sessionId: "chat", id: "atlas:map:a" },
  };
  const editor: NavLocation = {
    kind: "topic", topicId: "top_a", module: "plugin:atlas", object: { kind: "map", key: "a", page: 3 },
  };
  const state = pushHistory(createHistoryState<NavLocation>(preview), editor);
  const back = stepHistory(state, "back", () => true);
  expect(back.target).toEqual(preview);
  expect(stepHistory(back.state, "forward", () => true).target).toEqual(editor);
  expect(locationsEqual(preview, { ...preview, preview: { sessionId: "other", id: "atlas:map:a" } })).toBe(false);
});
