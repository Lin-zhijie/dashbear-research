/**
 * 宿主（大核桌面端）↔ 插件 iframe（插件自带 dist-ui/）通信协议。
 *
 * 协议版本：dashbear-plugin-bridge/v1
 * 所有消息都携带 instanceId：每个插件 iframe 实例拥有唯一 instanceId，
 * 宿主双向校验 event.source 与 instanceId，杜绝多课题 Keep-Alive 槽位之间串消息。
 *
 * 本文件只放协议常量、信封类型与校验辅助函数，不含任何具体插件的业务知识。
 */

/** 协议标识；宿主与插件两侧必须完全一致。 */
export const PLUGIN_BRIDGE_PROTOCOL = "dashbear-plugin-bridge/v1";

/** 插件 → 宿主：宿主必须实现的 RPC 方法清单。 */
export const PLUGIN_BRIDGE_METHODS = [
  "invoke",
  "fs.readText",
  "fs.writeText",
  "fs.openInOs",
  "openExternalUrl",
  "ui.toast",
  "host.openRun",
  "host.openFile",
  "host.openPluginLink",
  "host.resolvePluginObject",
  "host.listPluginObjects",
  "host.listPluginBacklinks",
] as const;

export type PluginBridgeMethod = (typeof PLUGIN_BRIDGE_METHODS)[number];

/** 宿主 → 插件：可广播的事件清单。 */
export const HOST_TO_PLUGIN_EVENTS = [
  "theme",
  "side-rail-width",
  "refresh",
  "scope",
  "nav-apply",
  "open-object",
  // Legacy wire names only. The workspace does not create a tab or split for them.
  "inspector-sync",
  "inspector-action",
] as const;

export type HostToPluginEvent = (typeof HOST_TO_PLUGIN_EVENTS)[number];

/** 插件 → 宿主：可上报的事件清单。 */
export const PLUGIN_TO_HOST_EVENTS = [
  "nav-push",
  "history-trigger",
  "shortcut",
  "state-snapshot",
  "document-selection",
  "page-context",
  "side-rail-width",
  // Legacy wire names only. The workspace does not create a tab or split for them.
  "inspector-sync",
  "inspector-action",
] as const;

export type PluginToHostEvent = (typeof PLUGIN_TO_HOST_EVENTS)[number];

/** 插件工作范围：与 PluginHostBridge.scope 同构。 */
export interface PluginBridgeScope {
  scopeId: string;
  workspaceRoot: string;
  displayName: string;
}

/** 导航现场快照：插件自报状态或宿主回放状态都用这一形状。 */
export interface PluginBridgeState {
  [key: string]: unknown;
}

/** 导航请求：seq 用于宿主识别同一次导航，state 为插件自有视图状态。 */
export interface PluginBridgeNavRequest {
  seq: number;
  state?: PluginBridgeState;
}

/** 宿主在握手时下发给插件的环境信息。 */
export interface PluginBridgeInitPayload {
  scope: PluginBridgeScope;
  theme: "light" | "dark";
  accent: string;
  title: string;
  refreshToken: number;
  /** Shared width of internal page navigation, in CSS pixels. */
  sideRailWidth?: number;
  /** 课题工作区资产 URL 前缀：dashbear-plugin://<pluginId>/<scopeId>/ */
  assetUrlBase: string;
  /** @deprecated 仅兼容旧宿主。当前工作台不设置此字段，详情始终留在插件内。 */
  hostInspector?: boolean;
  /** 恢复现场用；首次进入无现场时省略。 */
  navRequest?: PluginBridgeNavRequest;
}

export interface PluginBridgeEnvelope {
  protocol: string;
  instanceId: string;
}

/** 插件 → 宿主：iframe 就绪握手。 */
export interface PluginBridgeReadyMessage extends PluginBridgeEnvelope {
  type: "ready";
}

/** 插件 → 宿主：RPC 请求。 */
export interface PluginBridgeRequestMessage extends PluginBridgeEnvelope {
  type: "req";
  reqId: string;
  method: string;
  params?: unknown;
}

/** 宿主 → 插件：RPC 响应。 */
export interface PluginBridgeResponseMessage extends PluginBridgeEnvelope {
  type: "res";
  reqId: string;
  ok: boolean;
  result?: unknown;
  error?: { code?: string; message: string };
}

/** 双向事件。 */
export interface PluginBridgeEventMessage extends PluginBridgeEnvelope {
  type: "event";
  event: string;
  payload?: unknown;
}

export type PluginBridgeMessage =
  | PluginBridgeReadyMessage
  | PluginBridgeRequestMessage
  | PluginBridgeResponseMessage
  | PluginBridgeEventMessage;

/** 校验信封：协议标识与 instanceId 都必须合法。 */
export function isPluginBridgeEnvelope(value: unknown): value is PluginBridgeEnvelope {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<PluginBridgeEnvelope>;
  return (
    candidate.protocol === PLUGIN_BRIDGE_PROTOCOL &&
    typeof candidate.instanceId === "string" &&
    candidate.instanceId.length > 0
  );
}

/** 校验完整消息：信封合法且 type 属于已知集合。 */
export function isPluginBridgeMessage(value: unknown): value is PluginBridgeMessage {
  if (!isPluginBridgeEnvelope(value)) return false;
  const type = (value as { type?: unknown }).type;
  if (type === "ready") return true;
  if (type === "req") {
    return typeof (value as PluginBridgeRequestMessage).reqId === "string";
  }
  if (type === "res") {
    return typeof (value as PluginBridgeResponseMessage).reqId === "string";
  }
  if (type === "event") {
    return typeof (value as PluginBridgeEventMessage).event === "string";
  }
  return false;
}

/** 校验 RPC 方法名是否在宿主实现清单内。 */
export function isPluginBridgeMethod(value: unknown): value is PluginBridgeMethod {
  return (
    typeof value === "string" &&
    (PLUGIN_BRIDGE_METHODS as readonly string[]).includes(value)
  );
}

/** 浅比较两份插件现场快照。 */
export function pluginStatesEqual(
  a?: PluginBridgeState,
  b?: PluginBridgeState,
): boolean {
  const left = a ?? {};
  const right = b ?? {};
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  for (const key of keys) {
    if (left[key] !== right[key]) return false;
  }
  return true;
}

/**
 * 拼装插件 iframe 嵌入 URL。
 * manifest.ui.embedQuery 提供的参数优先写入，宿主自身的 mode/instanceId/theme/accent 后写覆盖。
 */
export function buildPluginEmbedUrl(params: {
  pluginId: string;
  entryHtml: string;
  instanceId: string;
  theme: string;
  accent: string;
  embedQuery?: string | undefined;
  /**
   * 插件清单版本号。插件路径或启用状态变更后宿主递增它，iframe 因 URL 变化而重新加载，
   * 不需要重建 host 组件、也不影响 keep-alive 现场。
   */
  reloadToken?: number | undefined;
}): string {
  const query = new URLSearchParams();
  const raw = params.embedQuery ?? "";
  const rawQuery = raw.includes("?") ? raw.slice(raw.indexOf("?") + 1) : raw;
  for (const [key, value] of new URLSearchParams(rawQuery).entries()) {
    query.set(key, value);
  }
  query.set("mode", "embedded");
  query.set("instanceId", params.instanceId);
  query.set("theme", params.theme);
  query.set("accent", params.accent);
  if (params.reloadToken !== undefined) query.set("pluginsRevision", String(params.reloadToken));
  const entry = params.entryHtml.replace(/^\/+/, "");
  return (
    "dashbear-plugin-ui://" +
    encodeURIComponent(params.pluginId) +
    "/" +
    entry +
    "?" +
    query.toString()
  );
}

/** 课题工作区资产 URL 前缀（插件侧 resolveAssetUrl 同步拼接，0ms 语义）。 */
export function buildPluginAssetUrlBase(pluginId: string, scopeId: string): string {
  return (
    "dashbear-plugin://" +
    encodeURIComponent(pluginId) +
    "/" +
    encodeURIComponent(scopeId) +
    "/"
  );
}
