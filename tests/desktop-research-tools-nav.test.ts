import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { matchesPluginName, pluginLabel, withPluginLabels } from "../desktop/renderer-src/plugin-labels.js";
import type { PaneTab } from "../desktop/renderer-src/views/sessions/session-pane-bus.js";
import { afterEach, expect, it, vi } from "vitest";
import type { ArtifactWorkspaceItem, PluginDescriptor } from "../desktop/renderer-src/types.js";
import { parseLink, type LinkRequest } from "../desktop/renderer-src/links.js";
import { launcherAddress, paneTabInfo, SessionPaneLauncher } from "../desktop/renderer-src/views/sessions/SessionPaneTabs.js";
import { isChatSurface, isTopicPage } from "../desktop/renderer-src/views/sessions/TopicPane.js";
import { openArtifact, searchArtifactSources } from "../desktop/renderer-src/views/sessions/artifact-search.js";

function plugin(id: string, enabled = true): PluginDescriptor {
  return {
    enabled, runtime: [],
    manifest: {
      id, displayName: "示例 " + id, standaloneName: id, version: "0.1.1", description: "",
      workspaceDir: id, standaloneCommand: "", uiIcon: "book",
      layer1: { title: "", coverage: "", assetLocation: "", bootstrapTool: "", tools: [] },
      ui: { mode: "iframe", entryHtml: "index.html", distDir: "dist", inspector: { label: "图层" },
        links: [{ kind: "map", label: "图" }] },
      artifactWorkspace: { action: "object.workspace", listAction: "object.workspaces" },
    },
  };
}

it("点号文件名留在课题内搜索，网址仍然可打开", () => {
  expect(launcherAddress("main.pdf")).toBe("");
  expect(launcherAddress(" 技术笔记.MD ")).toBe("");
  expect(launcherAddress("example.org")).toBe("https://example.org/");
  expect(launcherAddress("https://example.org/main.pdf")).toBe("https://example.org/main.pdf");
});

function render(plugins: PluginDescriptor[], ids: PaneTab[] = [], hasDirtyFiles = false) {
  return renderToStaticMarkup(React.createElement(SessionPaneLauncher, {
    topicId: "test", ids, plugins, artifacts: [], files: [], hasDirtyFiles,
    onChoose: vi.fn(), onFile: vi.fn(), onWeb: vi.fn(), onCancel: vi.fn(), onNotify: vi.fn(),
  }));
}

afterEach(() => vi.unstubAllGlobals());

it("打开状态使用有名称的角标，草稿和加载失败仍然可辨认", () => {
  const plugins = [plugin("atlas"), { ...plugin("broken"), loadError: "缺少入口" }];
  const html = render(plugins, ["plugin:atlas", "plugin:broken", "files", "reports"], true);
  expect(html.match(/aria-label="已打开"/g)).toHaveLength(2);
  expect(html).not.toContain(">已打开<");
  expect(html).toContain('class="srp-tool-badge" role="img"');
  expect(html).toContain('aria-label="不可用" title="缺少入口"');
  expect(html).toContain("<small>有草稿</small>");
  expect(render(plugins)).not.toContain('aria-label="已打开"');
});

it("旧清单与新清单使用相同工具名，原名称和 ID 仍可搜索，第三方名称不截断", () => {
  for (const [id, previous, current] of [
    ["literature", "文献台", "文献"], ["news", "新闻台", "新闻"], ["diagram", "绘图台", "绘图"],
    ["writing", "写作台", "中文写作"], ["paper", "论文写作台", "论文写作"],
  ] as const) {
    const old = plugin(id);
    old.manifest.displayName = old.manifest.standaloneName = previous;
    const normalized = withPluginLabels(old);
    expect(normalized.manifest.standaloneName).toBe(current);
    expect(old.manifest.displayName).toBe(previous);
    expect(render([normalized])).toContain("<span>" + current + "</span>");
    expect(paneTabInfo(("plugin:" + id) as PaneTab, [], [], [normalized]).label).toBe(current);
    for (const q of [id, previous, current]) expect(matchesPluginName(normalized.manifest, q)).toBe(true);
    expect(withPluginLabels(normalized)).toBe(normalized);
  }
  expect(pluginLabel("other", "写作台")).toBe("写作台");
  expect(pluginLabel("writing", "我的写作台")).toBe("我的写作台");
});

it("右栏新标签按清单区分研究工具与内置工具，首屏不查询产物、不挂载 iframe", () => {
  const list = vi.fn();
  vi.stubGlobal("window", { dashbear: { listTopicArtifacts: list } });
  const plugins = [plugin("atlas"), plugin("absent", false)];
  const html = render(plugins);
  expect(html).toMatch(/研究工具.*srp-open-plugin:atlas.*示例 atlas.*内置工具.*srp-open-board.*srp-open-terminal/);
  expect(html).not.toMatch(/iframe|示例 absent|研究工具布局|单栏|双栏|本页专家/);
  expect(render([])).not.toContain("研究工具");
  expect(render([])).toContain("srp-open-files");
  expect(list).not.toHaveBeenCalled();
  expect(paneTabInfo("plugin:atlas", [], [], plugins).label).toBe("示例 atlas");
  expect(isTopicPage("inspector:atlas")).toBe(false);
  expect(isChatSurface("plugin:atlas")).toBe(true);
  expect(isTopicPage("plugin:atlas")).toBe(true);
});

it("空查询零请求，来源各自返回，迟到结果和停用来源不参加下一次查询", async () => {
  let finish!: (items: ArtifactWorkspaceItem[]) => void;
  const slow = new Promise<ArtifactWorkspaceItem[]>(resolve => { finish = resolve; });
  const list = vi.fn(async ({ pluginId, query }) => {
    if (pluginId === "slow") return slow;
    if (pluginId === "failed") throw new Error("not loaded");
    return [{ pluginId, id: query, title: query }];
  });
  vi.stubGlobal("window", { dashbear: { listTopicArtifacts: list } });
  const publish = vi.fn();
  const plugins = [plugin("fast"), plugin("slow"), plugin("failed"), plugin("disabled", false)];
  searchArtifactSources("test", "", plugins, publish);
  expect(list).not.toHaveBeenCalled();
  const cancel = searchArtifactSources("test", "甲", plugins, publish);
  expect(list).toHaveBeenCalledTimes(3);
  expect(list).toHaveBeenCalledWith({ topicId: "test", pluginId: "slow", query: "甲", limit: 6 });
  await new Promise(resolve => setImmediate(resolve));
  expect(publish).toHaveBeenLastCalledWith({ items: [expect.objectContaining({ title: "甲" })], pending: true, failed: ["示例 failed"] });
  cancel();
  searchArtifactSources("test", "乙", [plugin("fast")], publish);
  finish([]);
  await new Promise(resolve => setImmediate(resolve));
  expect(publish).toHaveBeenCalledTimes(4);
  expect(publish).toHaveBeenLastCalledWith({ items: [expect.objectContaining({ title: "乙" })], pending: false, failed: [] });
});

it("列表条目使用正式链接，缺少对应种类时按档案回退，不猜插件路径", () => {
  const target = new EventTarget();
  vi.stubGlobal("window", target);
  const plugins = [plugin("atlas")];
  const notify = vi.fn();
  const item: ArtifactWorkspaceItem = {
    id: "atlas:map:a", kind: "map", pluginId: "atlas", key: "A/一#%?", title: "同名",
    relativeDir: "atlas/a", readmePath: "atlas/a/README.md", readmeExists: true,
  };
  const requests: LinkRequest[] = [];
  target.addEventListener("dashbear:open-link", e => requests.push((e as CustomEvent).detail));
  openArtifact("t", item, plugins, notify);
  openArtifact("t", { ...item, kind: "unlisted" }, plugins, notify);
  openArtifact("t", { ...item, readmeExists: false }, [], notify);
  expect(requests).toHaveLength(2);
  expect(parseLink(requests[0]!, plugins)).toMatchObject({ type: "plugin", topicId: "t", key: item.key, kind: "map" });
  expect(parseLink(requests[1]!, plugins)).toMatchObject({ type: "file", topicId: "t", path: item.readmePath });
  expect(notify).toHaveBeenCalledTimes(1);
});
