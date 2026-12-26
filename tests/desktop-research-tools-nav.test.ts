import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { ResearchToolsNav } from "../desktop/renderer-src/views/ResearchToolsNav.js";

afterEach(() => vi.unstubAllGlobals());

function render(getItem: Storage["getItem"]) {
  vi.stubGlobal("localStorage", { getItem });
  return renderToStaticMarkup(React.createElement(ResearchToolsNav, {
    shortcutsEnabled: true,
    children: React.createElement("button", { type: "button" }, "示例工具"),
  }));
}

it("研究工具默认双栏，列数按钮独立于展开按钮", () => {
  const html = render(() => null);
  expect(html).toContain('data-columns="2"');
  expect(html).toMatch(/aria-expanded="true"[^>]*>研究工具.*?<\/button><div [^>]*aria-label="研究工具布局"/);
  expect(html).toMatch(/aria-pressed="false"[^>]*>单栏<\/button>/);
  expect(html).toMatch(/aria-pressed="true"[^>]*>双栏<\/button>/);
  expect(html).toContain("示例工具");
});

it.each(["1", "2"])("重新挂载时使用已保存的 %s 栏布局", value => {
  const html = render(key => key === "dashbear.researchToolsColumns" ? value : null);
  expect(html).toContain('data-columns="' + value + '"');
  expect(html.match(/aria-pressed="true"/g)).toHaveLength(1);
  expect(html.match(/aria-pressed="true"[^>]*>([^<]+)/)?.[1]).toBe(value === "1" ? "单栏" : "双栏");
});

it("布局设置异常时工具仍可见", () => {
  expect(render(() => "0")).toContain('data-columns="2"');
  expect(render(() => { throw new Error("storage blocked"); })).toContain("示例工具");
});
