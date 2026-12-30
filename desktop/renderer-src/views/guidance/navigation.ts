import type { GuidanceSubRoute } from "../../navigation-history.js";

export type GuidanceMode = "bots" | "standards" | "catalog";
export type GuidanceRoute = Required<GuidanceSubRoute>;

export function guidanceMode(route: GuidanceSubRoute): GuidanceMode {
  switch (route.scopeTab) {
    case "core":
    case "plugins": return "standards";
    case "catalog": return "catalog";
    default: return "bots";
  }
}

// botId 记住用户选择的范围，规范页在共同范围内临时显示 lastRole。
export function displayedRole(route: GuidanceRoute) {
  return guidanceMode(route) === "standards" && route.botId === "@all" ? route.lastRole : route.botId;
}

// 宿主合并上一次子路由。切页或换角色时显式清空旧对象、搜索和展开项。
export function enterGuidance(mode: GuidanceMode, botId: string, previous = "core"): GuidanceRoute {
  const lastRole = botId === "@all" ? previous : botId;
  const plugin = lastRole !== "core" && lastRole !== "general";
  const pluginId = mode === "standards" && plugin ? lastRole : "";
  return {
    scopeTab: mode === "standards" ? (pluginId ? "plugins" : "core") : mode,
    botId, lastRole, pluginId, section: "overview", coreId: "", pluginItem: "__bootstrap__",
    catalogKind: plugin && botId !== "@all" ? "MCP" : "平台内置",
    operation: "", query: "",
  };
}

export function restoreGuidance(sub: GuidanceSubRoute = {}): GuidanceRoute {
  // 旧历史记录里规范来源与 Bot 选择互相独立，前者优先。
  const mode = guidanceMode(sub);
  const root = sub.scopeTab === "plugins" && sub.pluginId || "core";
  const botId = sub.scopeTab === "general" ? "general"
    : mode === "standards" && !sub.lastRole ? root : sub.botId || "@all";
  const route = enterGuidance(mode, botId, sub.lastRole);
  if (mode === "catalog") {
    route.catalogKind = sub.catalogKind ?? route.catalogKind;
    route.operation = sub.operation ?? "";
    route.query = sub.query ?? "";
  }
  if (mode === "standards") {
    route.section = sub.section ?? "overview";
    route.coreId = sub.coreId || "";
    route.pluginItem = sub.pluginItem || "__bootstrap__";
  }
  return route;
}
