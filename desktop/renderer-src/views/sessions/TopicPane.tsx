import { PaneSession } from "./PaneLocation.js";
import React, { createContext, useCallback, useContext, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { PluginDescriptor, TopicModuleId } from "../../types.js";
import type { PluginTab } from "./session-pane-bus.js";

export const pageLabels = { overview: "概览", tasks: "任务", reports: "报告", files: "文件", git: "Git" };
export type TopicPage = keyof typeof pageLabels;
type HostedPage = Exclude<TopicPage, "files"> | PluginTab;

export function isTopicPage(id?: string): id is TopicPage | `plugin:${string}` {
  return !!id && (Object.hasOwn(pageLabels, id) || id.startsWith("plugin:"));
}
export function isChatSurface(id?: TopicModuleId) {
  return id === "sessions" || isTopicPage(id);
}

type Mount = (page: HostedPage, node: HTMLDivElement | null, previous?: HTMLDivElement | null) => void;
export const ActiveOutlet = createContext(true);
export type PaneHosts = Partial<Record<HostedPage, HTMLDivElement | null>>;
export const TopicPane = createContext<{
  module?: TopicModuleId;
  plugins: PluginDescriptor[];
  expanded: boolean;
  setExpanded: (next: boolean) => void;
  request?: { seq: number; sessionId?: string | undefined; page: TopicModuleId; preview?: {sessionId: string; id: string}; path?: string; anchor?: string; take: () => boolean };
  cancelPending: () => void;
  mount: Mount;
  hosts?: PaneHosts;
  select: (page: TopicModuleId, filePath?: string) => void;
  navigateFile: (path: string, mode?: "push" | "replace") => void;
}>({ plugins: [], expanded: false, setExpanded() {}, mount() {}, select() {}, navigateFile() {}, cancelPending() {} });

// React removes an outlet when switching chats or splitting the pane. Park
// live frames *before* their ancestor leaves the document to avoid a reload.
const detachFrame = new WeakMap<HTMLDivElement, () => void>();

export function TopicPaneOutlet({ page, label }: { page: HostedPage; label?: string }) {
  const { mount, hosts } = useContext(TopicPane);
  const sessionId = useContext(PaneSession);
  const active = useContext(ActiveOutlet);
  const previous = useRef<HTMLDivElement | null>(null);
  const attach = useCallback((node: HTMLDivElement | null) => {
    const last = previous.current;
    if (last) detachFrame.get(last)?.();
    previous.current = node;
    if (active) mount(page, node, last);
  }, [mount, page, active]);
  const owner = hosts?.[page];
  // 课题级编辑器只有一份。第二个会话要显式接过它，不能让后台挂载抢走当前页面。
  const other = active && owner && owner.dataset.outletSession !== sessionId;
  return <>
    <div ref={attach} className="db-topic-slot srp-topic-host" data-pane-page={page}
      data-outlet-session={sessionId} hidden={!!other} style={other ? { display: "none" } : undefined}
      data-reply-source={label ?? pageLabels[page as TopicPage]} />
    {other && <div className="db-window-placeholder">此页正在另一会话中显示
      <button className="db-btn" onClick={() => mount(page, previous.current)}>移到这里</button>
    </div>}
  </>;
}

// Keep one editor per topic and plugin. Unlike appendChild, moveBefore
// preserves an iframe's browsing context, selection and unsaved edits.
export function useFrameRoot(host?: HTMLDivElement | null) {
  const [root] = useState(() => {
    const node = document.createElement("div");
    node.className = "db-topic-slot";
    return node;
  });
  useLayoutEffect(() => {
    const park = () => {
      root.style.display = "none";
      if (root.ownerDocument === document && root.isConnected && document.body.moveBefore) document.body.moveBefore(root, null);
      else document.body.appendChild(root);
    };
    if (!host) {
      if (!root.isConnected) park();
      return;
    }
    root.style.display = "";
    if (root.ownerDocument === host.ownerDocument && host.isConnected && root.isConnected && host.moveBefore) host.moveBefore(root, null);
    else host.appendChild(root);
    window.dispatchEvent(new Event("db-workspace-moved"));
    detachFrame.set(host, park);
    return () => {
      detachFrame.delete(host);
      if (host.contains(root)) park();
    };
  }, [root, host]);
  useLayoutEffect(() => () => root.remove(), [root]);
  return root;
}

// The page belongs to the topic's LRU slot. Move its DOM between split slots
// without recreating editors, resetting scroll positions, or duplicating views.
export function DockedPage({ host, children }: React.PropsWithChildren<{ host?: HTMLDivElement | null }>) {
  const [root] = useState(() => {
    const node = document.createElement("div");
    node.className = "db-topic-slot";
    return node;
  });
  const visited = useRef(false);
  useLayoutEffect(() => {
    if (!host) return;
    visited.current = true;
    host.appendChild(root);
    return () => root.remove();
  }, [root, host]);
  return host || visited.current
    ? createPortal(<PaneSession.Provider value={host?.dataset.outletSession}>{children}</PaneSession.Provider>, root)
    : null;
}
