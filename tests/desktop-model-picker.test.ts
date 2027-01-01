import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { ModelSelect } from "../desktop/renderer-src/views/ModelPicker.js";

function renderModel(compact: boolean, model = "fast-a") {
  const models = [
    { label: "Fast", id: "fast-a", efforts: ["low", "high"] },
    { label: "Pro", id: "pro-b", efforts: [] },
    { label: "Pro", id: "pro-c", efforts: [] },
  ];
  return renderToStaticMarkup(React.createElement(ModelSelect, {
    compact, model, models, provider: "agy", effort: "high", ariaLabel: "策略 1 的 Agent", onChange() {},
  }));
}

it("简洁模式显示模型名称，悬停保留完整 ID，提交值和推理强度不变", () => {
  const html = renderModel(true);
  expect(html).toMatch(/<select[^>]*title="Fast \(fast-a\)"/);
  expect(html).toMatch(/value="fast-a"[^>]*selected="">Fast<\/option>/);
  expect(html).toContain('value="high" selected=""');
  expect(renderModel(false)).toContain(">Fast (fast-a)</option>");
});

it("简洁模式仍区分同名路由，目录缺失时保留不可用提示", () => {
  const html = renderModel(true, "pro-c");
  expect(html).toContain(">Pro (pro-b)</option>");
  expect(html).toContain('selected="">Pro (pro-c)</option>');
  expect(renderModel(true, "gone")).toContain("原模型不在当前目录");
});
