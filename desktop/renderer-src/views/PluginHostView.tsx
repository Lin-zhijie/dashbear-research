import { requestLink } from "../links.js";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { PluginDescriptor, TopicRecord } from "../types.js";
import { pluginContext, usePageEvents } from "./PageWorkspace.js";
import {
  buildPluginAssetUrlBase,
  buildPluginEmbedUrl,
  isPluginBridgeMessage,
  isPluginBridgeMethod,
  PLUGIN_BRIDGE_PROTOCOL,
  pluginStatesEqual,
  type PluginBridgeInitPayload,
  type PluginBridgeState,
} from "../plugin-bridge-protocol.js";

interface Props {
  plugin: PluginDescriptor;
  topic: TopicRecord;
  /** 宿主当前解析后的主题（light/dark）。 */
  theme: "light" | "dark";
  /** 宿主当前强调色。 */
  accent: string;
  refreshToken: number;
  /** 插件清单版本：路径或启用状态变更后递增，用于重新加载 iframe。 */
  pluginsRevision?: number;
  /** 该 iframe 是否允许驻留（跨课题全局 LRU 判定）。 */
  alive: boolean;
  visible: boolean;
  onOpenFile: (path: string) => void;
  /** 宿主历史栈回放的导航现场。 */
  navRequest?: { seq: number; state?: PluginBridgeState } | null;
  /** 被 LRU 淘汰后重新进入时用于恢复现场的缓存。 */
  readCachedState?: () => PluginBridgeState | undefined;
  onPluginNavigate: (state: PluginBridgeState, mode: "push" | "replace") => void;
  onPluginStateSnapshot: (state: PluginBridgeState) => void;
  onHistoryTrigger: (
    direction: "back" | "forward",
    source: "dom-mouse" | "dom-keyboard",
  ) => void;
  onShortcut: (key: string) => void;
  onOpenRun: (runId: string) => void;
  onToast: (message: string, isError?: boolean) => void;
}

let instanceCounter = 0;

type CrossPluginReturn = {
  topicId: string;
  targetPluginId: string;
  label: string;
  uri: string;
};
let activeReturnBanner: CrossPluginReturn | null = null;
const returnListeners = new Set<() => void>();
function setReturnBanner(next: CrossPluginReturn | null) {
  activeReturnBanner = next;
  returnListeners.forEach(fn => fn());
}

function createInstanceId(pluginId: string): string {
  instanceCounter += 1;
  const random = Math.random().toString(36).slice(2, 10);
  return pluginId + "-" + Date.now().toString(36) + "-" + instanceCounter + "-" + random;
}

/**
 * 100% 通用的插件宿主视图。
 *
 * - 插件声明 manifest.ui.mode === "iframe" 时：用 <iframe> 承载插件自带 dist-ui/，
 *   宿主与插件之间只通过 dashbear-plugin-bridge/v1 的 postMessage 协议通信；
 * - 大核前端零插件源码依赖：不 import 任何插件包，也不认识任何具体插件 ID；
 * - 未声明 UI 的纯工具型插件：展示内置兜底视图（名称、描述、已注册 MCP 工具、运行时依赖）。
 */
export const PluginHostView: React.FC<Props> = ({
  plugin,
  topic,
  theme,
  accent,
  refreshToken,
  pluginsRevision = 0,
  alive: retained,
  visible,
  onOpenFile,
  navRequest,
  readCachedState,
  onPluginNavigate,
  onPluginStateSnapshot,
  onHistoryTrigger,
  onShortcut,
  onOpenRun,
  onToast,
}) => {
  // After a restart only the foreground frame starts immediately.
  const [visited, setVisited] = useState(visible);
  useEffect(() => {
    if (!retained) setVisited(false);
    else if (visible) setVisited(true);
  }, [visible, retained]);
  const alive = retained && (visible || visited);
  const pluginId = plugin.manifest.id;
  const page = usePageEvents();
  const version = refreshToken + (page?.result ?? 0);
  const sentVersion = useRef<number | undefined>(undefined);
  const report = page?.report;
  useEffect(() => () => report?.(null), [report, alive]);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const inspectorIframeRef = useRef<HTMLIFrameElement | null>(null);
  const instanceIdRef = useRef<string>("");
  if (instanceIdRef.current === "") {
    instanceIdRef.current = createInstanceId(pluginId);
  }
  const instanceId = instanceIdRef.current;
  const inspectorInstanceIdRef = useRef<string>("");
  if (inspectorInstanceIdRef.current === "") {
    inspectorInstanceIdRef.current = createInstanceId(pluginId + "-inspector");
  }
  const inspectorInstanceId = inspectorInstanceIdRef.current;
  const [ready, setReady] = useState(0);
  const [inspectorReady, setInspectorReady] = useState(0);
  const lastInspectorSyncRef = useRef<unknown>(undefined);
  const opening = useRef<{requestId:string;seq:number;confirmed?:string} | null>(null);
  const materialKey = useRef<string | undefined>(undefined);
  useEffect(()=>{
    if (!alive) {
      setReady(0);
      setInspectorReady(0);
      lastInspectorSyncRef.current = undefined;
      materialKey.current = undefined;
      opening.current = null;
    }
  },[alive]);
  const lastLocalStateRef = useRef<PluginBridgeState | undefined>(undefined);

  const ui = plugin.manifest.ui;
  const hasIframeUi = ui?.mode === "iframe" && typeof ui.entryHtml === "string";
  const inspector = hasIframeUi && ui?.inspector?.label?.trim() ? ui.inspector : undefined;
  const setToolLabel = page?.setToolLabel;

  // 若插件在清单中声明了 ui.inspector，自动向宿主右侧栏登记通用检视标签（零具体插件硬编码）。
  useEffect(() => {
    if (!setToolLabel) return;
    if (!inspector) {
      setToolLabel("");
      return;
    }
    setToolLabel(inspector.label.trim());
    return () => setToolLabel("");
  }, [setToolLabel, inspector?.label]);

  const scope = useMemo(
    () => ({
      scopeId: topic.id,
      workspaceRoot: topic.workspaceRoot,
      displayName: topic.title,
    }),
    [topic.id, topic.workspaceRoot, topic.title],
  );

  const assetUrlBase = useMemo(
    () => buildPluginAssetUrlBase(pluginId, topic.id),
    [pluginId, topic.id],
  );

  // 地址只携带初始配色，之后走桥接事件。更换主题不应重新加载全部驻留的 iframe。
  const [initialColors] = useState(() => ({ theme, accent }));
  const embedUrl = useMemo(() => {
    if (!hasIframeUi || !ui) return "";
    return buildPluginEmbedUrl({
      pluginId,
      entryHtml: ui.entryHtml,
      instanceId,
      ...initialColors,
      embedQuery: ui.embedQuery,
      reloadToken: pluginsRevision,
    });
  }, [hasIframeUi, ui, pluginId, instanceId, initialColors, pluginsRevision]);

  const inspectorEmbedUrl = useMemo(() => {
    if (!hasIframeUi || !ui || !inspector) return "";
    return buildPluginEmbedUrl({
      pluginId,
      entryHtml: ui.entryHtml,
      instanceId: inspectorInstanceId,
      ...initialColors,
      embedQuery: inspector.query ?? ui.embedQuery,
      reloadToken: pluginsRevision,
    });
  }, [hasIframeUi, ui, inspector, pluginId, inspectorInstanceId, initialColors, pluginsRevision]);

  const postToPlugin = useCallback(
    (message: Record<string, unknown>) => {
      const target = iframeRef.current?.contentWindow;
      if (!target) return;
      // 自定义协议源无法可靠取 origin；入站消息一律用 event.source + instanceId 双重校验。
      target.postMessage({ protocol: PLUGIN_BRIDGE_PROTOCOL, instanceId, ...message }, "*");
    },
    [instanceId],
  );

  const postToInspector = useCallback(
    (message: Record<string, unknown>) => {
      const target = inspectorIframeRef.current?.contentWindow;
      if (!target) return;
      target.postMessage({ protocol: PLUGIN_BRIDGE_PROTOCOL, instanceId: inspectorInstanceId, ...message }, "*");
    },
    [inspectorInstanceId],
  );

  const sendInit = useCallback(() => {
    const payload: PluginBridgeInitPayload = {
      scope,
      theme,
      accent,
      title: topic.title,
      refreshToken: version,
      assetUrlBase,
      ...(inspector ? { hostInspector: true } : {}),
    };
    // The iframe can reload independently between host renders. Read the
    // latest full workspace snapshot at its ready handshake.
    const state = page?.link ? undefined : readCachedState?.() ?? navRequest?.state;
    if (state !== undefined) {
      payload.navRequest = { seq: navRequest?.seq ?? 0, state };
    }
    sentVersion.current = version;
    postToPlugin({ type: "init", payload });
  }, [
    scope,
    theme,
    accent,
    topic.title,
    version,
    assetUrlBase,
    inspector,
    readCachedState,
    page?.link,
    navRequest,
    postToPlugin,
  ]);

  const sendInspectorInit = useCallback(() => {
    const payload: PluginBridgeInitPayload = {
      scope,
      theme,
      accent,
      title: topic.title,
      refreshToken: version,
      assetUrlBase,
      hostInspector: true,
    };
    postToInspector({ type: "init", payload });
    if (lastInspectorSyncRef.current !== undefined) {
      postToInspector({ type: "event", event: "inspector-sync", payload: lastInspectorSyncRef.current });
    }
  }, [scope, theme, accent, topic.title, version, assetUrlBase, postToInspector]);

  const handleBridgeRequest = useCallback(
    async (reqId: string, method: string, params: unknown): Promise<unknown> => {
      if (!isPluginBridgeMethod(method)) {
        throw new Error("宿主未实现的方法：" + method);
      }
      switch (method) {
        case "invoke": {
          const input = (params ?? {}) as { action?: string; payload?: unknown };
          if (typeof input.action !== "string" || input.action.length === 0) {
            throw new Error("invoke 缺少 action");
          }
          return window.dashbear.pluginInvoke({
            pluginId,
            topicId: topic.id,
            action: input.action,
            payload: input.payload,
          });
        }
        case "fs.readText": {
          const input = (params ?? {}) as { relativePath?: string };
          const res = await window.dashbear.pluginFsRead({
            pluginId,
            topicId: topic.id,
            relativePath: String(input.relativePath ?? ""),
          });
          return { ...res, relativePath: String(input.relativePath ?? "") };
        }
        case "fs.writeText": {
          const input = (params ?? {}) as { relativePath?: string; content?: string };
          return window.dashbear.pluginFsWrite({
            pluginId,
            topicId: topic.id,
            relativePath: String(input.relativePath ?? ""),
            content: String(input.content ?? ""),
          });
        }
        case "fs.openInOs": {
          const input = (params ?? {}) as { relativePath?: string };
          await window.dashbear.pluginFsOpen({
            pluginId,
            topicId: topic.id,
            relativePath: input.relativePath,
          });
          return { ok: true };
        }
        case "openExternalUrl": {
          const input = (params ?? {}) as { url?: string };
          await window.dashbear.openExternalUrl(String(input.url ?? ""));
          return { ok: true };
        }
        case "ui.toast": {
          const input = (params ?? {}) as { message?: string; level?: string };
          onToast(String(input.message ?? ""), input.level === "error");
          return { ok: true };
        }
        case "host.openFile": {
          const path = (params as { relativePath?: unknown })?.relativePath;
          if (typeof path !== "string" || !path || /^(?:[a-z]+:|[/\\])/i.test(path) ||
              path.split(/[/\\]/).includes("..") || path.includes("\0")) throw Error("无效的课题文件路径");
          onOpenFile(path);
          return { ok: true };
        }
        case "host.openRun": {
          const input = (params ?? {}) as { runId?: string };
          if (typeof input.runId === "string" && input.runId.length > 0) {
            onOpenRun(input.runId);
          }
          return { ok: true };
        }
        case "host.openPluginLink": {
          const input = (params ?? {}) as {
            uri?: string;
            returnTo?: { label?: string; uri?: string };
          };
          const uri = typeof input.uri === "string" ? input.uri.trim() : "";
          if (!uri.startsWith("dashbear://plugin/")) throw new Error("无效的插件对象链接");
          const targetPluginId = uri.slice("dashbear://plugin/".length).split("/")[0] || "";
          if (
            input.returnTo &&
            typeof input.returnTo.label === "string" &&
            input.returnTo.label.trim() &&
            typeof input.returnTo.uri === "string" &&
            input.returnTo.uri.startsWith("dashbear://plugin/")
          ) {
            setReturnBanner({
              topicId: topic.id,
              targetPluginId,
              label: input.returnTo.label.trim(),
              uri: input.returnTo.uri.trim(),
            });
          } else {
            setReturnBanner(null);
          }
          requestLink({ topicId: topic.id, href: uri });
          return { ok: true };
        }
        case "host.resolvePluginObject": {
          const input = (params ?? {}) as { uri?: string; includeEmbedBytes?: boolean };
          const uri = typeof input.uri === "string" ? input.uri.trim() : "";
          if (!uri.startsWith("dashbear://plugin/")) throw new Error("无效的插件对象链接");
          return window.dashbear.resolvePluginAsset({
            topicId: topic.id,
            uri,
            includeEmbedBytes: Boolean(input.includeEmbedBytes),
          });
        }
        case "host.listPluginObjects": {
          const input = (params ?? {}) as { pluginId?: string; query?: string; limit?: number };
          return window.dashbear.listTopicArtifacts({
            topicId: topic.id,
            ...(typeof input.pluginId === "string" && input.pluginId.trim()
              ? { pluginId: input.pluginId.trim() }
              : {}),
            ...(typeof input.query === "string" && input.query.trim() ? { query: input.query.trim() } : {}),
            ...(typeof input.limit === "number" ? { limit: input.limit } : {}),
          });
        }
        case "host.listPluginBacklinks": {
          const input = (params ?? {}) as {
            targetPluginId?: string;
            targetKind?: string;
            targetKey?: string;
          };
          return window.dashbear.listPluginBacklinks({
            topicId: topic.id,
            targetPluginId:
              typeof input.targetPluginId === "string" && input.targetPluginId.trim()
                ? input.targetPluginId.trim()
                : pluginId,
            ...(typeof input.targetKind === "string" && input.targetKind.trim()
              ? { targetKind: input.targetKind.trim() }
              : {}),
            ...(typeof input.targetKey === "string" && input.targetKey.trim()
              ? { targetKey: input.targetKey.trim() }
              : {}),
          });
        }
        default:
          throw new Error("宿主未实现的方法：" + method);
      }
    },
    [pluginId, topic.id, onOpenRun, onOpenFile, onToast],
  );

  const handleBridgeEvent = useCallback(
    (event: string, payload: unknown) => {
      const current = opening.current;
      const locating = visible && current && current.seq === page?.link?.seq;
      if (event === "open-link") {
        const href = (payload as {href?:unknown} | null)?.href;
        if (visible && typeof href === "string" && /^(https?|dashbear):\/\//i.test(href)) requestLink({topicId:topic.id,href});
        return;
      }
      if (event === "page-context") {
        const context = pluginContext(payload);
        materialKey.current = context?.key;
        report?.(context);
        if (locating && current.confirmed && current.confirmed === context?.key) {
          opening.current = null;
          page?.onLocated?.(current.seq,current.confirmed);
        }
        return;
      }
      if (event === "open-object-result") {
        const result = payload as {requestId?:unknown;ok?:unknown;key?:unknown;error?:unknown} | null;
        if (!locating || result?.requestId !== current.requestId) return;
        if (result?.ok !== true || typeof result.key !== "string" || !result.key.trim() || result.key.length>2048) {
          opening.current = null;
          page?.onLocated?.(current.seq,undefined,typeof result?.error === "string" && result.error ?
            result.error.slice(0,240) : "插件未找到该对象");
        } else if (result.key === materialKey.current) {
          opening.current = null;
          page?.onLocated?.(current.seq,result.key);
        } else {
          // A bridge may acknowledge before React publishes its page context.
          current.confirmed = result.key;
        }
        return;
      }
      if (event === "document-selection") {
        const frame = iframeRef.current;
        if (!visible || !frame) return;
        const rect = frame.getBoundingClientRect();
        const item = payload as { x: number; y: number; top?: number; right?: number } | null;
        const selection = item && Number.isFinite(item.x) && Number.isFinite(item.y)
          ? { ...item, x: rect.left + item.x, y: rect.top + item.y,
              top: rect.top + (Number.isFinite(item.top) ? item.top! : item.y - 24),
              right: rect.left + (Number.isFinite(item.right) ? item.right! : item.x) } : null;
        window.dispatchEvent(new CustomEvent("dashbear:document-selection", { detail: { topic: topic.id, pageId:"plugin:"+pluginId, selection } }));
        return;
      }
      if (event === "nav-push") {
        const input = (payload ?? {}) as { state?: PluginBridgeState; mode?: string };
        const state = input.state ?? {};
        lastLocalStateRef.current = state;
        onPluginNavigate(state, input.mode === "replace" ? "replace" : "push");
        return;
      }
      if (event === "state-snapshot") {
        const input = (payload ?? {}) as { state?: PluginBridgeState };
        const state = input.state ?? {};
        lastLocalStateRef.current = state;
        onPluginStateSnapshot(state);
        return;
      }
      if (event === "history-trigger") {
        const input = (payload ?? {}) as { direction?: string; source?: string };
        const direction = input.direction === "forward" ? "forward" : "back";
        const source = input.source === "dom-keyboard" ? "dom-keyboard" : "dom-mouse";
        onHistoryTrigger(direction, source);
        return;
      }
      if (event === "inspector-sync") {
        lastInspectorSyncRef.current = payload;
        postToInspector({ type: "event", event: "inspector-sync", payload });
        const focus = Boolean((payload as { focus?: unknown } | null)?.focus);
        if (focus && visible) {
          page?.revealTool?.();
        }
        return;
      }
      if (event === "shortcut") {
        const input = (payload ?? {}) as { key?: string };
        if (typeof input.key === "string" && input.key.length > 0) {
          onShortcut(input.key);
        }
      }
    },
    [onPluginNavigate, onPluginStateSnapshot, onHistoryTrigger, onShortcut, topic.id, visible, pluginId, report, page?.link?.seq, page?.onLocated, page?.revealTool, postToInspector],
  );

  useEffect(() => {
    if (!alive) return;
    const onMessage = (event: MessageEvent) => {
      const message = event.data;
      if (!isPluginBridgeMessage(message)) return;
      const fromMain =
        !!iframeRef.current &&
        event.source === iframeRef.current.contentWindow &&
        message.instanceId === instanceId;
      const fromInspector =
        !!inspector &&
        !!inspectorIframeRef.current &&
        event.source === inspectorIframeRef.current.contentWindow &&
        message.instanceId === inspectorInstanceId;
      // 多课题 Keep-Alive 隔离：必须同时匹配来源窗口与 instanceId。
      if (!fromMain && !fromInspector) return;
      const reply = fromInspector ? postToInspector : postToPlugin;
      if (message.type === "ready") {
        if (fromInspector) {
          setInspectorReady(n => n + 1);
          sendInspectorInit();
        } else {
          opening.current = null;
          materialKey.current = undefined;
          setReady(n=>n+1);
          sendInit();
        }
        return;
      }
      if (message.type === "event") {
        if (fromInspector) {
          if (message.event === "inspector-action") {
            postToPlugin({ type: "event", event: "inspector-action", payload: message.payload });
          } else if (message.event === "open-link") {
            handleBridgeEvent(message.event, message.payload);
          } else if (message.event === "shortcut") {
            handleBridgeEvent(message.event, message.payload);
          }
          return;
        }
        handleBridgeEvent(message.event, message.payload);
        return;
      }
      if (message.type === "req") {
        void handleBridgeRequest(message.reqId, message.method, message.params).then(
          result => {
            reply({ type: "res", reqId: message.reqId, ok: true, result });
          },
          error => {
            reply({
              type: "res",
              reqId: message.reqId,
              ok: false,
              error: {
                message: error instanceof Error ? error.message : String(error),
              },
            });
          },
        );
      }
    };
    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("message", onMessage);
    };
  }, [alive, instanceId, inspector, inspectorInstanceId, sendInit, sendInspectorInit, handleBridgeRequest, handleBridgeEvent, postToPlugin, postToInspector]);

  // 主题 / 强调色 / 刷新令牌变化时同步给插件（含挂靠检视器）。
  useEffect(() => {
    if (!alive) return;
    if (ready) postToPlugin({ type: "event", event: "theme", payload: { theme, accent } });
    if (inspectorReady) postToInspector({ type: "event", event: "theme", payload: { theme, accent } });
  }, [alive, ready, inspectorReady, theme, accent, postToPlugin, postToInspector]);

  useEffect(() => {
    // init 已包含当前版本。后台的多次更新合并到下次显示时交付。
    if (!alive || !ready || !visible || sentVersion.current === version) return;
    sentVersion.current = version;
    postToPlugin({ type: "event", event: "refresh", payload: { refreshToken: version } });
    if (inspectorReady) {
      postToInspector({ type: "event", event: "refresh", payload: { refreshToken: version } });
    }
  }, [alive, ready, inspectorReady, visible, version, postToPlugin, postToInspector]);
  useEffect(() => {
    if (!alive || !ready || !visible || !page?.link) {
      opening.current = null;
      return;
    }
    const {seq,...object} = page.link;
    if (opening.current?.seq === seq) return;
    const requestId = instanceId+"-"+ready+"-"+seq;
    opening.current = {seq,requestId};
    postToPlugin({type:"event",event:"open-object",payload:{...object,requestId}});
  }, [alive,ready,visible,page?.link,postToPlugin,instanceId]);

  // 宿主历史栈回放：把现场同步回插件（插件自己发起的导航不重复回放）。
  useEffect(() => {
    if (!alive || !ready || !navRequest || page?.link) return;
    const state = navRequest.state;
    if (state === undefined) return;
    if (pluginStatesEqual(state, lastLocalStateRef.current)) return;
    lastLocalStateRef.current = state;
    postToPlugin({
      type: "event",
      event: "nav-apply",
      payload: { seq: navRequest.seq, state },
    });
  }, [alive, ready, navRequest, postToPlugin]);

  const [returnBanner, setLocalReturnBanner] = useState<CrossPluginReturn | null>(() => activeReturnBanner);
  useEffect(() => {
    const sync = () => setLocalReturnBanner(activeReturnBanner);
    returnListeners.add(sync);
    return () => {
      returnListeners.delete(sync);
    };
  }, []);

  const prevVisibleRef = useRef(visible);
  useEffect(() => {
    if (visible && !prevVisibleRef.current && alive && ready) {
      postToPlugin({ type: "event", event: "refresh", payload: { reason: "tab-visible" } });
      if (inspectorReady) {
        postToInspector({ type: "event", event: "refresh", payload: { reason: "tab-visible" } });
      }
    }
    prevVisibleRef.current = visible;
  }, [visible, alive, ready, inspectorReady, postToPlugin, postToInspector]);

  if (!hasIframeUi) {
    const tools = plugin.manifest.layer1?.tools ?? [];
    return (
      <div className="db-page-scroll" data-testid={"view-plugin-" + pluginId}>
        <div className="db-page-header">
          <div>
            <h1>{plugin.manifest.displayName}</h1>
            <p className="db-page-subtitle">{plugin.manifest.description}</p>
          </div>
        </div>
        <div className="db-section-card">
          <div className="db-section-head">
            <h3>已注册 MCP 工具（{tools.length}）</h3>
          </div>
          {tools.length === 0 ? (
            <div style={{ fontSize: 13, color: "var(--db-ink-muted)" }}>
              该插件未声明 MCP 工具。
            </div>
          ) : (
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
              {tools.map(name => (
                <span key={name} className="db-pill">
                  {name}
                </span>
              ))}
            </div>
          )}
        </div>
        <div className="db-section-card">
          <div className="db-section-head">
            <h3>运行时依赖</h3>
          </div>
          {(plugin.runtime ?? []).length === 0 ? (
            <div style={{ fontSize: 13, color: "var(--db-ink-muted)" }}>
              该插件未声明外部运行时依赖。
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {plugin.runtime.map(item => (
                <div key={item.id} style={{ fontSize: 13 }}>
                  <strong>{item.label}</strong>
                  <span style={{ color: "var(--db-ink-muted)" }}>：{item.detail}</span>
                </div>
              ))}
            </div>
          )}
        </div>
        {plugin.loadError ? (
          <div className="db-section-card">
            <div className="db-section-head">
              <h3>加载提示</h3>
            </div>
            <div style={{ fontSize: 13, color: "var(--db-ink-muted)" }}>
              {plugin.loadError}
            </div>
          </div>
        ) : null}
      </div>
    );
  }

  const showReturnBar =
    visible &&
    returnBanner &&
    returnBanner.topicId === topic.id &&
    returnBanner.targetPluginId === pluginId;

  return (
    <div
      className="db-page-fixed"
      data-testid={"view-plugin-" + pluginId}
      data-plugin-host={pluginId}
      style={{ position: "relative" }}
    >
      {showReturnBar ? (
        <div
          style={{
            position: "absolute",
            top: 10,
            right: 16,
            zIndex: 40,
            display: "inline-flex",
            alignItems: "center",
            gap: 8,
            padding: "6px 12px",
            borderRadius: 999,
            background: "var(--card, #fff)",
            border: "1px solid var(--line, #dedee0)",
            boxShadow: "var(--shadow-sm, 0 2px 8px rgba(20, 22, 30, 0.08))",
            fontSize: 12,
          }}
        >
          <button
            type="button"
            className="db-btn db-btn-primary"
            style={{ padding: "3px 10px", fontSize: 12, borderRadius: 999 }}
            onClick={() => {
              const targetUri = returnBanner.uri;
              setReturnBanner(null);
              requestLink({ topicId: topic.id, href: targetUri });
            }}
          >
            ← 返回 {returnBanner.label}
          </button>
          <button
            type="button"
            aria-label="关闭返回提示"
            style={{
              border: 0,
              background: "transparent",
              color: "var(--muted, #64748b)",
              cursor: "pointer",
              padding: "0 2px",
              fontSize: 14,
              lineHeight: 1,
            }}
            onClick={() => setReturnBanner(null)}
          >
            ×
          </button>
        </div>
      ) : null}
      {alive ? (
        <iframe
          ref={iframeRef}
          className="db-plugin-iframe"
          title={plugin.manifest.displayName}
          src={embedUrl}
          data-testid={"plugin-iframe-" + pluginId}
          data-instance-id={instanceId}
          allow="clipboard-read; clipboard-write"
        />
      ) : (
        <div className="db-empty" style={{ marginTop: 64 }}>
          <strong>{plugin.manifest.displayName}</strong>
          <span>该插件视图已从内存中释放，重新进入即可恢复现场。</span>
        </div>
      )}
      {alive && inspector && page?.toolHost?.element
        ? createPortal(
            <iframe
              ref={inspectorIframeRef}
              className="db-plugin-inspector-iframe"
              title={`${plugin.manifest.displayName} · ${inspector.label}`}
              src={inspectorEmbedUrl}
              data-testid={"plugin-inspector-iframe-" + pluginId}
              data-instance-id={inspectorInstanceId}
              allow="clipboard-read; clipboard-write"
            />,
            page.toolHost.element,
          )
        : null}
    </div>
  );
};
