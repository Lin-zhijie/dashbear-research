import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { ChatRole } from "../desktop/renderer-src/chat-types.js";
import { BlocksIcon, ModuleIcon } from "../desktop/renderer-src/icons.js";
import { RoleList } from "../desktop/renderer-src/views/RoleUI.js";

const custom: ChatRole = {
  id: "fourth", name: "第四位专家", description: "示例", source: "独立插件",
  version: "1", available: true, instructions: "", defaultInstructions: "", common: "",
};

it("指导中心侧栏按来源分组，收起后保留当前专家，未安装专家时省去空分组", () => {
  const core = { ...custom, id: "core", name: "课题 Bot" };
  const general = { ...custom, id: "general", name: "通用助手" };
  const render = (directory: boolean, roles = [custom, core, general]) =>
    renderToStaticMarkup(React.createElement(RoleList, {
      roles, directory, configuring: true, choose: vi.fn(), selected: custom.id,
    }));
  const sidebar = render(true);
  expect(sidebar).toMatch(/内置角色.*guidance-root-core.*guidance-root-general.*插件专家.*guidance-root-fourth/s);
  for (const html of [sidebar, render(false)]) {
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(1);
    expect(html).toMatch(/aria-pressed="true"[^>]*guidance-root-fourth/);
  }
  expect(render(false)).not.toContain("插件专家");
  expect(render(true, [core, general])).not.toContain("插件专家");
});

it("研究工具按照插件声明显示不同图标，未知名称回退为通用模块", () => {
  const icon = (name: string) => renderToStaticMarkup(React.createElement(ModuleIcon, { name }));
  const fallback = renderToStaticMarkup(React.createElement(BlocksIcon, { size: 17 }));
  expect(icon("other")).toBe(fallback);
  expect(new Set([fallback, ...["book", "newspaper", "workflow"].map(icon)]).size).toBe(4);
});
