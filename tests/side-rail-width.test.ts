import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { HOST_TO_PLUGIN_EVENTS, PLUGIN_TO_HOST_EVENTS } from "../desktop/renderer-src/plugin-bridge-protocol.js";

async function session(saved?: string) {
  const setItem = vi.fn();
  const setProperty = vi.fn();
  const listeners = new Map<string, (event: { key: string }) => void>();
  vi.stubGlobal("window", {
    localStorage: { getItem: () => saved ?? null, setItem },
    addEventListener: (event: string, callback: (event: { key: string }) => void) => listeners.set(event, callback),
  });
  vi.stubGlobal("document", { documentElement: { style: { setProperty } } });
  const api = await import("../packages/ui-tokens/side-rail.js");
  return { ...api, setItem, setProperty, notifyStorage: (value: string) => {
    saved = value;
    listeners.get("storage")!({ key: "dashbear.side-rail.width.v1" });
  } };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("页内右侧栏", () => {
  it("同一偏好驱动所有页面，跨窗口更新不重复写回", async () => {
    const rail = await session("bad");
    expect(rail.getSideRailWidth()).toBe(336);
    const html = renderToStaticMarkup(createElement(rail.SideRailHandle));
    expect(html).toContain('role="separator"');
    expect(html).toContain('aria-valuenow="336"');
    const changed = vi.fn();
    const stop = rail.subscribeSideRail(changed);
    rail.setSideRailWidth(384);
    rail.setSideRailWidth(384);
    expect(rail.setProperty).toHaveBeenLastCalledWith("--db-side-rail-width", "384px");
    expect(rail.setItem).toHaveBeenCalledTimes(1);
    rail.notifyStorage("312");
    expect(rail.getSideRailWidth()).toBe(312);
    expect(changed).toHaveBeenCalledTimes(2);
    stop();
    rail.notifyStorage("256");
    expect(changed).toHaveBeenCalledTimes(2);
    expect(rail.setItem).toHaveBeenCalledTimes(1);
  });

  it("嵌入页只上报本地拖动，宿主更新不回传，独立版偏好保持不变", async () => {
    const rail = await session("280");
    expect(rail.getSideRailWidth()).toBe(280);
    const emit = vi.fn();
    rail.connectSideRail(336, emit);
    rail.setSideRailWidth(392);
    expect(emit).toHaveBeenCalledWith(392);
    rail.connectSideRail(480);
    rail.notifyStorage("260");
    expect(rail.getSideRailWidth()).toBe(480);
    expect(emit).toHaveBeenCalledTimes(1);
    expect(rail.setItem).not.toHaveBeenCalled();
    for (const events of [HOST_TO_PLUGIN_EVENTS, PLUGIN_TO_HOST_EVENTS]) {
      expect(events).toContain("side-rail-width");
    }
  });

  it("缺少宿主支持时仍可独立调节，忽略越界及非数字消息", async () => {
    const rail = await session();
    const emit = vi.fn();
    for (const bad of [255, 481, NaN, Infinity, "280", null, undefined]) {
      rail.connectSideRail(bad, emit);
      rail.setSideRailWidth(bad);
    }
    expect(rail.getSideRailWidth()).toBe(336);
    rail.setSideRailWidth(319.9);
    expect(rail.getSideRailWidth()).toBe(320);
    expect(emit).not.toHaveBeenCalled();
    expect(rail.setItem).toHaveBeenCalledTimes(1);
  });

  it("内置页和 PDF 书签均在本页提供同一个调节控件", () => {
    for (const name of ["TasksView", "GitHistoryView", "TopicFilesView", "TopicReportsView"]) {
      const source = readFileSync("desktop/renderer-src/views/" + name + ".tsx", "utf8");
      expect(source).toContain("<SideRailHandle");
    }
    expect(readFileSync("packages/document-kit/src/pdf.tsx", "utf8")).toContain("<SideRailHandle");
  });
});
