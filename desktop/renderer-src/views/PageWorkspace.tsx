import { PaneSession } from "./sessions/PaneLocation.js";
import React, { createContext, useContext, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import type { PageContext } from "../page-chat-types.js";
import { useFrameRoot } from "./sessions/TopicPane.js";

type PageEvents = {
  report: (context: PageContext | null) => void;
  result: number;
  link?: { seq: number; path?: string; key?: string; kind?: string; page?: number; anchor?: string };
  onLocated?: (seq: number, key?: string, error?: string) => void;
};
const Page = createContext<PageEvents | null>(null);
export const usePageEvents = () => useContext(Page);

// 仅接受描述当前材料的字段。聊天指令、收件人、任务标识和课题均不来自 iframe。
export function pluginContext(value: unknown): PageContext | null {
  if (!value || typeof value !== "object") return null;
  const item = value as Record<string,unknown>;
  const text = (key: string, max: number) => {
    const v = item[key];
    return typeof v === "string" && !v.includes("\0") && v.trim() && v.length<=max ? v.trim() : undefined;
  };
  const key = text("key",2048), title = text("title",512);
  if (!key || !title) return null;
  const path = text("path",2048)?.replaceAll("\\","/");
  if (path && (/^(\/|[a-z]:)/i.test(path) || path.split("/").includes(".."))) return null;
  return { key, title, path, location:text("location",80), detail:text("detail",1200), selection:text("selection",12000),
    revision:text("revision",160), dirty:item.dirty===true };
}

type Props = {
  pageId: `plugin:${string}`;
  host?: HTMLDivElement | null;
  link?: PageEvents["link"];
  onLocated?: PageEvents["onLocated"];
  children: React.ReactNode;
};

export function PageWorkspace({pageId, host, link, onLocated, children}: Props) {
  const [, report] = useState<PageContext | null>(null);
  const root = useFrameRoot(host);
  const events = useMemo<PageEvents>(() => ({ report, result: 0, link, onLocated }), [link, onLocated]);

  return createPortal(
    <PaneSession.Provider value={host?.dataset.outletSession}><Page.Provider value={events}>
      <div className="db-page-workspace" data-plugin-page={pageId}>
        <div className="db-topic-slot">{children}</div>
      </div>
    </Page.Provider></PaneSession.Provider>, root,
  );
}
