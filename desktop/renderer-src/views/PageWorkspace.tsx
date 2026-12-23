import React, { createContext, useContext, useLayoutEffect, useMemo, useRef, useState } from "react";
import { watchDocumentSelection, type DocumentSelection } from "@dashbear/document-kit";
import type { PageContext } from "../page-chat-types.js";
import type { TopicRecord } from "../types.js";

import { RightSidebar, type ToolHost } from "./page-chat/RightSidebar.js";
export { RightSidebarToggle } from "./page-chat/RightSidebar.js";
type PageEvents = {
  report: (context: PageContext | null) => void;
  result: number;
  link?: { seq: number; path?: string; key?: string; kind?: string; page?: number; anchor?: string };
  onLocated?: (seq: number, key?: string, error?: string) => void;
  toolHost: ToolHost | null;
  setToolLabel: (label: string) => void;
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
  return { key, title, path, detail:text("detail",1200), selection:text("selection",12000),
    revision:text("revision",160), dirty:item.dirty===true };
}

type Props = {
  topic:TopicRecord;
  pageId:string;
  visible:boolean;
  enabled?:boolean;
  label?:string;
  title:string;
  origin?:string;
  link?:PageEvents["link"];
  openSession:(id:string, messageId?:string)=>void;
  visitSeq?:number;
  originKey?:string;
  originMessageId?:string;
  onDismissOrigin?:()=>void;
  onLocated?:PageEvents["onLocated"];
  children:React.ReactNode;
};

export function PageWorkspace({topic,pageId,visible,enabled=true,label,title,origin,link,openSession,children,
  visitSeq,originKey,originMessageId,onDismissOrigin,onLocated}:Props) {
  const [object,report] = useState<PageContext | null>(null);
  const [selection,select] = useState<string>();
  const [toolHost,setToolHost] = useState<ToolHost | null>(null);
  const [toolLabel,setToolLabel] = useState("");
  const confirmed = useRef<{seq?:number; key:string; origin:string} | null>(null);
  const key = object?.key ?? "@page";
  const matches = visible && enabled && !!origin && !!object && originKey === key;
  useLayoutEffect(()=>{
    const last = confirmed.current;
    if (last && last.origin === origin && last.seq === visitSeq && last.key !== key) {
      confirmed.current = null;
      onDismissOrigin?.();
    } else if (matches && origin) {
      confirmed.current = {seq:visitSeq, key, origin};
    } else confirmed.current = null;
  },[key,origin,visitSeq,matches,onDismissOrigin]);
  const [result,refresh] = useState(0);
  const events = useMemo(()=>({report,result,link,onLocated,toolHost,setToolLabel}),[result,link,onLocated,toolHost]);
  const surface = useRef<HTMLDivElement>(null);
  const plugin = pageId.startsWith("plugin:");
  useLayoutEffect(()=>{
    select(undefined);
    if (!visible || !enabled) return;
    const offer = (s:DocumentSelection | null) => {
      if (!s || typeof s.quote!=="string" || !s.quote.trim()) return;
      const page = Number.isInteger(s.page) ? "第 "+s.page+" 页" : "";
      const ref = [page,s.heading].filter(Boolean).join(" · ");
      select(((ref ? ref+"\n" : "")+s.quote.trim()).slice(0,12000));
    };
    if (!plugin) {
      const clear = (e:PointerEvent) => {
        if (e.target instanceof Element && surface.current?.contains(e.target)) select(undefined);
      };
      const stop = watchDocumentSelection((s,el)=>{
        if (el && surface.current?.contains(el)) offer(s);
      });
      document.addEventListener("pointerdown",clear,true);
      return ()=>{ stop(); document.removeEventListener("pointerdown",clear,true); };
    }
    const listener = (event:Event)=>{
      const data = (event as CustomEvent).detail;
      if (data?.topic===topic.id && data.pageId===pageId) {
        if (!data.selection) select(undefined);
        else offer(data.selection);
      }
    };
    window.addEventListener("dashbear:document-selection",listener);
    return ()=>window.removeEventListener("dashbear:document-selection",listener);
  },[topic.id,pageId,visible,enabled,plugin,object?.key,object?.path]);

  const material = object ?? {key:"@page", title};
  return (
    <div className="db-page-workspace">
      <Page.Provider value={events}>
        <div className="db-topic-slot" ref={surface}>{children}</div>
      </Page.Provider>
      {visible && enabled && <RightSidebar key={pageId} toolLabel={toolLabel} setToolHost={setToolHost}
          origin={matches ? origin : undefined} originMessageId={originMessageId}
          visitSeq={visitSeq} locating={!!link} dismiss={onDismissOrigin}
          topicId={topic.id} workspaceRoot={topic.workspaceRoot} pageId={pageId}
          topicTitle={topic.title} roleId={plugin ? pageId.slice(7) : pageId==="tasks" ? "general" : "core"}
          label={label} visible={visible}
          context={selection ? {...material,selection} : material}
          onOpenSession={openSession} onResult={()=>refresh(n=>n+1)} />}
    </div>
  );
}
