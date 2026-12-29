import React, { createContext, useCallback, useContext, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { TopicModuleId } from "../../types.js";

export const pageLabels = { overview: "概览", tasks: "任务", reports: "报告", files: "文件", git: "Git" };
export type TopicPage = keyof typeof pageLabels;
type HostedPage = Exclude<TopicPage, "files">;

export function isTopicPage(id?: string): id is TopicPage {
  return !!id && Object.hasOwn(pageLabels, id);
}
export function isChatSurface(id?: TopicModuleId) {
  return id === "sessions" || isTopicPage(id);
}

type Mount = (page: HostedPage, node: HTMLDivElement | null) => void;
export type PaneHosts = Partial<Record<HostedPage, HTMLDivElement | null>>;
export const TopicPane = createContext<{
  module?: TopicModuleId;
  expanded: boolean;
  setExpanded: (next: boolean) => void;
  request?: { seq: number; page: TopicPage | "sessions"; path?: string; anchor?: string; take: () => boolean };
  cancelPending: () => void;
  mount: Mount;
  select: (page: TopicPage | "sessions", filePath?: string) => void;
  navigateFile: (path: string, mode?: "push" | "replace") => void;
}>({ expanded: false, setExpanded() {}, mount() {}, select() {}, navigateFile() {}, cancelPending() {} });

export function TopicPaneOutlet({ page }: { page: HostedPage }) {
  const { mount } = useContext(TopicPane);
  const attach = useCallback((node: HTMLDivElement | null) => mount(page, node), [mount, page]);
  return <div ref={attach} className="db-topic-slot srp-topic-host" data-pane-page={page}
    data-reply-source={pageLabels[page]} />;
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

// Restore side by side in the same render that asks the composer for focus.
// Waiting for a parent effect would focus an input still hidden by CSS.
export function usePaneMaximization(focusSeq: number) {
  const [maximizedAt, maximizeAt] = useState<number | null>(null);
  const setMaximized = useCallback((next: boolean) => maximizeAt(next ? focusSeq : null), [focusSeq]);
  return [maximizedAt === focusSeq, setMaximized] as const;
}
