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

type Mount = (page: HostedPage, node: HTMLDivElement | null) => void;
export type PaneHosts = Partial<Record<HostedPage, HTMLDivElement | null>>;
export const TopicPane = createContext<{
  module?: TopicModuleId;
  plugins: PluginDescriptor[];
  expanded: boolean;
  setExpanded: (next: boolean) => void;
  request?: { seq: number; page: TopicModuleId; preview?: {sessionId: string; id: string}; path?: string; anchor?: string; take: () => boolean };
  cancelPending: () => void;
  mount: Mount;
  select: (page: TopicModuleId, filePath?: string) => void;
  navigateFile: (path: string, mode?: "push" | "replace") => void;
}>({ plugins: [], expanded: false, setExpanded() {}, mount() {}, select() {}, navigateFile() {}, cancelPending() {} });

// React removes an outlet when switching chats or splitting the pane. Park
// live frames *before* their ancestor leaves the document to avoid a reload.
const detachFrame = new WeakMap<HTMLDivElement, () => void>();

export function TopicPaneOutlet({ page, label }: { page: HostedPage; label?: string }) {
  const { mount } = useContext(TopicPane);
  const previous = useRef<HTMLDivElement | null>(null);
  const attach = useCallback((node: HTMLDivElement | null) => {
    if (previous.current) detachFrame.get(previous.current)?.();
    previous.current = node;
    mount(page, node);
  }, [mount, page]);
  return <div ref={attach} className="db-topic-slot srp-topic-host" data-pane-page={page}
    data-reply-source={label ?? pageLabels[page as TopicPage]} />;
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
      if (root.isConnected && document.body.moveBefore) document.body.moveBefore(root, null);
      else document.body.appendChild(root);
    };
    if (!host) {
      if (!root.isConnected) park();
      return;
    }
    root.style.display = "";
    if (host.isConnected && root.isConnected && host.moveBefore) host.moveBefore(root, null);
    else host.appendChild(root);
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
  return host || visited.current ? createPortal(children, root) : null;
}
