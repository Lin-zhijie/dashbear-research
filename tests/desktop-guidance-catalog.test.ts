import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { CapabilityCatalog, CapabilityGroup, ChatRole } from "../desktop/renderer-src/chat-types.js";
import { createHistoryState, pushHistory, stepHistory, type NavLocation } from "../desktop/renderer-src/navigation-history.js";
import { RoleList } from "../desktop/renderer-src/views/RoleUI.js";
import { CatalogContent, operationKey } from "../desktop/renderer-src/views/guidance/Catalog.js";
import {
  displayedRole, enterGuidance, guidanceMode, restoreGuidance, type GuidanceRoute,
} from "../desktop/renderer-src/views/guidance/navigation.js";

it("首次打开保留共同偏好，兼容曾独立记录的通用助手、主干和插件来源", () => {
  const initial = restoreGuidance();
  expect([guidanceMode(initial), displayedRole(initial)]).toEqual(["bots", "@all"]);
  expect(displayedRole(restoreGuidance({ scopeTab: "general" }))).toBe("general");
  expect(displayedRole(restoreGuidance({ scopeTab: "core", botId: "foo", pluginId: "other" }))).toBe("core");
  const old = restoreGuidance({ scopeTab: "plugins", pluginId: "foo", pluginItem: "guide", botId: "@all" });
  expect([displayedRole(old), old.pluginItem]).toEqual(["foo", "guide"]);
});

it.each(["core", "general", "sample"])("共同范围临时恢复 %s，前进后退和主动改选互相独立", id => {
  const selected = enterGuidance("bots", id);
  const shared = enterGuidance("catalog", "@all", selected.lastRole);
  const standards = enterGuidance("standards", shared.botId, shared.lastRole);
  expect(displayedRole(standards)).toBe(id);
  expect(standards.scopeTab).toBe(id === "sample" ? "plugins" : "core");
  expect(displayedRole(enterGuidance("catalog", standards.botId, standards.lastRole))).toBe("@all");
  const next = enterGuidance("standards", "other", standards.lastRole);
  expect(enterGuidance("bots", next.botId, next.lastRole).botId).toBe("other");

  let state = createHistoryState<NavLocation>();
  const detail = { ...shared, catalogKind: "CLI" as const, operation: "key", query: "term" };
  for (const guidance of [selected, detail, standards, next]) {
    state = pushHistory(state, { kind: "global", view: "guidance", guidance });
  }
  for (const [direction, expected] of [["back", standards], ["back", detail], ["forward", standards]] as const) {
    const { state: history, target } = stepHistory(state, direction);
    expect(target?.kind === "global" && restoreGuidance(target.guidance)).toEqual(expected);
    state = history;
  }
});

it("三个页面的角色顺序一致，只有规范页原生禁用首行，通用助手仍可选", () => {
  const roles: ChatRole[] = ["core", "general", "example"].map(id => ({
    id, name: id, source: "来源", description: "", available: true,
    version: "1", common: "", instructions: "", defaultInstructions: "",
  }));
  const subtitles = { bots: "共同引导与偏好", standards: "按角色查看工作规范", catalog: "所有角色共有的能力" };
  for (const mode of ["bots", "standards", "catalog"] as const) {
    const route = enterGuidance(mode, "@all");
    const html = renderToStaticMarkup(React.createElement(RoleList, {
      mode, roles, configuring: true, directory: true, selected: displayedRole(route), preferred: route.botId, choose: vi.fn(),
    }));
    expect(html).toContain(subtitles[mode]);
    expect([...html.matchAll(/data-testid="guidance-root-(\w+)"/g)].map(m => m[1])).toEqual(["shared", ...roles.map(r => r.id)]);
    expect(html.includes("disabled=")).toBe(mode === "standards");
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(1);
    if (mode === "standards") {
      expect(html).toMatch(/guidance-root-shared"[^>]*disabled/);
      expect(html).toMatch(/aria-pressed="true"[^>]*guidance-root-core/);
    }
  }
});

const command: CapabilityGroup = {
  type: "CLI", source: "来源甲", heading: "工具箱", items: [
    { name: "sample list", title: "列表", description: "命令正文", flags: [{ name: "--scope", description: "查询范围" }] },
  ],
};
const tool: CapabilityGroup = {
  type: "MCP", source: "来源乙", heading: "工具箱", items: [{
    name: "sample list", title: "列表", description: "工具正文", condition: "仅受托期间开放",
    inputSchema: { type: "object", properties: { id: { type: ["string", "null"] }, nested: { description: {} }, extra: false }, required: ["id"] },
  }],
};
function render(data: CapabilityCatalog, fields: Partial<GuidanceRoute> = {}) {
  return renderToStaticMarkup(React.createElement(CatalogContent, {
    data, route: { ...enterGuidance("catalog", "@all"), ...fields }, navigate: vi.fn(), name: "所有 Bot",
  }));
}

it("搜索跨来源，同名命令与工具只展开所选对象，使用真实条件与参数", () => {
  const data = { notices: [], groups: [tool, command] };
  const query = "  SAMPLE list ";
  const cli = render(data, { query, operation: operationKey(command, command.items[0]!) });
  expect(cli).toContain("查询范围");
  expect(cli).not.toContain("工具正文");
  const mcp = render(data, { query, operation: operationKey(tool, tool.items[0]!) });
  expect(mcp).toMatch(/仅受托期间开放.*工具正文.*必填.*string \/ null.*参数定义/s);
  expect(mcp).not.toContain("--scope");
  expect(mcp.match(/aria-expanded="true"/g)).toHaveLength(1);
  expect(mcp.match(/data-op=/g)).toHaveLength(2);
});

it("缺少来源或搜索未命中时，不从旧路由恢复已失效的能力正文", () => {
  const fields = { query: "sample", operation: operationKey(tool, tool.items[0]!) };
  const empty = render({ notices: ["来源暂不可用"], groups: [] }, fields);
  expect(empty).toContain("来源暂不可用");
  expect(empty).not.toMatch(/工具正文|id<|data-op=/);
  expect(empty.match(/<span>0<\/span>/g)).toHaveLength(3);
  expect(render({ notices: [], groups: [command] }, { ...fields, query: "unknown" })).toMatch(/没有找到.*清空搜索/);
});

it("交互内容原文保留代码围栏与标签，禁止解析成页面节点", () => {
  const group: CapabilityGroup = {
    type: "平台内置", source: "共同引导", heading: "共同能力", items: [{
      name: "dashbear-html", title: "预览", description: "说明", text: "```dashbear-html\n<script>alert(1)</script>\n```",
    }],
  };
  const html = render({ notices: [], groups: [group] }, { operation: operationKey(group, group.items[0]!) });
  expect(html).toMatch(/```dashbear-html\n&lt;script&gt;/);
  expect(html).not.toContain("<script>");
});
