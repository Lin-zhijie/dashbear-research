import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRequire } from "node:module";
import {
  clampSplitRatio,
  computeQuickToggleSplit,
  computeSplitDrop,
  computeSwapSplit,
  computeTopTabClick,
  DEFAULT_SPLIT_RATIO,
  MAX_SPLIT_RATIO,
  MIN_SPLIT_RATIO,
  resolveSplitPanes,
  saveSplitPreference,
} from "../desktop/renderer-src/views/right-split-dock.js";
import { RightSidebar } from "../desktop/renderer-src/views/page-chat/RightSidebar.js";
import { savePreference } from "../desktop/renderer-src/views/page-chat/sidebar.js";
import {
  HOST_TO_PLUGIN_EVENTS,
  PLUGIN_TO_HOST_EVENTS,
} from "../desktop/renderer-src/plugin-bridge-protocol.js";

const require = createRequire(import.meta.url);
const { validateManifest } = require("../shared/plugin-discovery.cjs");

describe("right-split-dock 纯状态机", () => {
  it("约束分栏比例在合法区间并兜底异常值", () => {
    expect(clampSplitRatio(0.1)).toBe(MIN_SPLIT_RATIO);
    expect(clampSplitRatio(0.95)).toBe(MAX_SPLIT_RATIO);
    expect(clampSplitRatio(Number.NaN)).toBe(DEFAULT_SPLIT_RATIO);
    expect(clampSplitRatio(0.45678)).toBe(0.457);
  });

  it("少于 2 个标签自动收起分栏；上下半区绝不重复展示同一标签", () => {
    expect(resolveSplitPanes(["expert"], "expert", "tool")).toEqual({
      topTab: "expert",
      bottomTab: null,
      isSplit: false,
    });
    expect(resolveSplitPanes(["board", "files", "terminal"], "files", "files")).toEqual({
      topTab: "board",
      bottomTab: "files",
      isSplit: true,
    });
    expect(resolveSplitPanes(["board", "files", "terminal"], "board", "terminal")).toEqual({
      topTab: "board",
      bottomTab: "terminal",
      isSplit: true,
    });
  });

  it("向下拖放任意标签拆分为下半区，拖回顶栏合并恢复单栏", () => {
    const tabs = ["board", "files", "terminal"] as const;
    // 把非当前激活标签拖到下半区
    expect(computeSplitDrop(tabs, "board", null, "terminal", "bottom")).toEqual({
      topTab: "board",
      bottomTab: "terminal",
    });
    // 把当前激活标签拖到下半区：自动为上半区挑选其他标签
    expect(computeSplitDrop(tabs, "board", null, "board", "bottom")).toEqual({
      topTab: "files",
      bottomTab: "board",
    });
    // 已分栏时把当前下半区标签拖回顶栏：合并回单栏并激活该标签
    expect(computeSplitDrop(tabs, "board", "terminal", "terminal", "top")).toEqual({
      topTab: "terminal",
      bottomTab: null,
    });
  });

  it("一键分栏、上下互换与点击已停靠底栏标签自动互换", () => {
    const tabs = ["expert", "tool"] as const;
    expect(computeQuickToggleSplit(tabs, "expert", null)).toEqual({
      topTab: "expert",
      bottomTab: "tool",
    });
    expect(computeQuickToggleSplit(tabs, "expert", "tool")).toEqual({
      topTab: "expert",
      bottomTab: null,
    });
    expect(computeSwapSplit("expert", "tool")).toEqual({
      topTab: "tool",
      bottomTab: "expert",
    });
    expect(computeTopTabClick(tabs, "expert", "tool", "tool")).toEqual({
      topTab: "tool",
      bottomTab: "expert",
    });
  });
});

describe("RightSidebar 统一单行标签栏与上下分栏渲染", () => {
  it("挂载插件检视器标签时合并为单行标签栏，并支持上下分栏同时展示专家与检视器", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: store.get.bind(store),
      setItem: store.set.bind(store),
      removeItem: store.delete.bind(store),
    });
    try {
      savePreference("open", "true");
      const htmlSingle = renderToStaticMarkup(
        createElement(RightSidebar, {
          topicId: "top_1",
          pageId: "plugin:diagram",
          label: "问绘图专家",
          visible: true,
          context: { key: "fig-1", title: "架构图" },
          toolLabel: "图示详情",
          setToolHost: vi.fn(),
          onOpenSession: vi.fn(),
          onResult: vi.fn(),
        }),
      );
      expect(htmlSingle).toContain('data-testid="right-tab-expert"');
      expect(htmlSingle).toContain('data-testid="right-tab-tool"');
      expect(htmlSingle).toContain("绘图专家");
      expect(htmlSingle).toContain("图示详情");
      expect(htmlSingle).toContain('data-testid="right-split-toggle"');
      // 单行统一标签栏：仅出现 1 个 role="tablist"，不存在双重顶栏
      expect(htmlSingle.match(/role="tablist"/g)?.length).toBe(1);
      expect(htmlSingle).not.toContain('data-testid="right-split-divider"');

      // 开启持久化上下分栏后，同时展示分隔线、下半区头栏，且两个面板均不 hidden
      saveSplitPreference("dashbear.splitDock.rightSidebar:plugin:diagram", {
        bottomTab: "tool",
        ratio: 0.45,
      });
      const htmlSplit = renderToStaticMarkup(
        createElement(RightSidebar, {
          topicId: "top_1",
          pageId: "plugin:diagram",
          label: "问绘图专家",
          visible: true,
          context: { key: "fig-1", title: "架构图" },
          toolLabel: "图示详情",
          setToolHost: vi.fn(),
          onOpenSession: vi.fn(),
          onResult: vi.fn(),
        }),
      );
      expect(htmlSplit).toContain('data-testid="right-split-divider"');
      expect(htmlSplit).toContain('data-testid="right-split-bottom-head"');
      expect(htmlSplit).not.toMatch(/data-testid="right-pane-tool"[^>]*hidden/);
      expect(htmlSplit).not.toMatch(/data-testid="right-pane-expert"[^>]*hidden/);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("通用插件检视器契约校验（ui.inspector & bridge events）", () => {
  const baseManifest = {
    schemaVersion: 1,
    id: "sample-viewer",
    displayName: "示例台",
    standaloneName: "示例台",
    version: "0.1.1",
    description: "测试清单",
    workspaceDir: "sample",
    entry: "./dist/plugin.js",
    uiIcon: "workflow",
    layer1: {
      title: "示例",
      coverage: "测试",
      assetLocation: "<课题>/sample/",
      bootstrapTool: "sample_bootstrap",
      tools: ["sample_bootstrap"],
    },
    ui: {
      mode: "iframe",
      distDir: "./dist-ui",
      entryHtml: "index.html",
      embedQuery: "?mode=embedded",
    },
  };

  it("接受合法 ui.inspector，拒绝空标题、超长标题或协议前缀查询串", () => {
    expect(
      validateManifest({
        ...baseManifest,
        ui: {
          ...baseManifest.ui,
          inspector: { label: "对象详情", query: "?mode=embedded&panel=inspector" },
        },
      }),
    ).toEqual({ ok: true, errors: [] });

    const emptyLabel = validateManifest({
      ...baseManifest,
      ui: { ...baseManifest.ui, inspector: { label: "   " } },
    });
    expect(emptyLabel.ok).toBe(false);

    const badQuery = validateManifest({
      ...baseManifest,
      ui: { ...baseManifest.ui, inspector: { label: "详情", query: "javascript:alert(1)" } },
    });
    expect(badQuery.ok).toBe(false);
  });

  it("桥接协议声明 inspector-sync 与 inspector-action 双向事件", () => {
    expect(HOST_TO_PLUGIN_EVENTS).toContain("inspector-sync");
    expect(HOST_TO_PLUGIN_EVENTS).toContain("inspector-action");
    expect(PLUGIN_TO_HOST_EVENTS).toContain("inspector-sync");
    expect(PLUGIN_TO_HOST_EVENTS).toContain("inspector-action");
  });
});
