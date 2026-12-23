import React, { lazy, Suspense, useLayoutEffect, useRef, useState } from "react";
import type { PageChatProps } from "../../page-chat-types.js";
import { CloseIcon, SidebarToggleIcon } from "../../icons.js";
import {
  minPage, minSidebar, mountSidebar, preference, savePreference, sessionChoice, sidebarWidth, useSidebar,
} from "./sidebar.js";
import "./sidebar.css";

const PageChat = lazy(async () => ({ default: (await import("./PageChat.js")).PageChat }));

export function RightSidebarToggle() {
  const sidebar = useSidebar();
  if (!sidebar) return null;
  const label = sidebar.open ? "隐藏右侧栏" : "显示右侧栏";
  return <button type="button" className="db-icon-btn db-right-toggle" data-testid="right-sidebar-toggle"
    title={label} aria-label={label} aria-expanded={sidebar.open} onClick={sidebar.toggle}>
    <SidebarToggleIcon />
  </button>;
}

type Props = PageChatProps & {
  visitSeq?: number;
  origin?: string | undefined;
  locating?: boolean;
  originMessageId?: string;
  dismiss?: () => void;
  onOpenSession: (id: string, messageId?: string) => void;
  toolLabel: string;
  setToolHost: (host: ToolHost | null) => void;
};

export type ToolHost = { element: HTMLDivElement; visible: boolean };

export function RightSidebar({
  visitSeq, origin, originMessageId, locating, dismiss, toolLabel, setToolHost, ...page
}: Props) {
  const root = useRef<HTMLElement>(null);
  const tools = useRef<HTMLDivElement>(null);
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const [available, measure] = useState(0);
  const [preferred, resize] = useState(() => Number(preference("width")) || 388);
  const width = sidebarWidth(preferred, available);
  const pinKey = "pinned." + page.topicId;
  const toolKey = "tool." + page.pageId;
  const [pinned, setPin] = useState(() => preference(pinKey));
  const [issue, warn] = useState("");
  const [expanded, expand] = useState(() => preference("open"));
  const [tool, chooseTool] = useState(() => preference(toolKey));
  const key = JSON.stringify([visitSeq, page.context.key, page.context.runId, origin]);
  const [visit, setVisit] = useState({ key, source: origin, local: false, forceChat: !!origin });
  if (key !== visit.key) setVisit({ key, source: origin, local: false, forceChat: !!origin });

  // 首次有有效宽度时决定默认显隐。窗口缩放只改变排版，绝不结束一次访问。
  useLayoutEffect(() => {
    const workspace = root.current!.parentElement!;
    const measureWorkspace = () => {
      const size = workspace.clientWidth;
      if (!size) return;
      measure(size);
      expand(prev => prev ?? String(size >= minPage + minSidebar));
    };
    measureWorkspace();
    const observer = new ResizeObserver(measureWorkspace);
    observer.observe(workspace);
    return () => observer.disconnect();
  }, []);

  const { id, temporary } = sessionChoice(pinned, visit.source);
  const open = !!visit.source || expanded === "true";
  const external = !!toolLabel && tool === "other" && !visit.forceChat;
  const showTools = open && external;
  // 工具首次打开后保留卷动与折叠位置。隐藏时只保留现场，不读取目录。
  const openedTools = useRef(false);
  useLayoutEffect(() => {
    if (!showTools && !openedTools.current) return;
    openedTools.current = true;
    setToolHost({ element: tools.current!, visible: showTools });
    return () => setToolHost(null);
  }, [setToolHost, showTools]);
  const conversation = !!id && !visit.local && !external && open && !locating;
  function save(key: string, value?: string) {
    warn(savePreference(key, value) ? "" : "无法保存偏好，当前选择仅在本页有效。");
  }
  function pin(value?: string, unavailable = false) {
    save(pinKey, value);
    setPin(value);
    if (unavailable) closeVisit();
    else setVisit({ ...visit, source: id });
  }
  function closeVisit() {
    expand("true");
    chooseTool("chat");
    setVisit({ ...visit, source: undefined, local: false, forceChat: false });
    dismiss?.();
  }
  function toggle() {
    if (open) {
      setVisit({ ...visit, source: undefined, local: false, forceChat: false });
      dismiss?.();
    }
    expand(String(!open));
    save("open", String(!open));
  }
  function selectTool(value: string) {
    setVisit({ ...visit, forceChat: false });
    chooseTool(value);
    save(toolKey, value);
  }
  useLayoutEffect(() => mountSidebar({
    open, toggle,
    slot: conversation && host && id ? {
      topicId: page.topicId, host, sessionId: id,
      messageId: id === origin ? originMessageId : undefined,
      pinned, pin, material: page.context, open: page.onOpenSession,
    } : undefined,
  }));

  function changeWidth(next: number) {
    const value = sidebarWidth(next, available);
    resize(value);
    save("width", String(value));
  }
  return <aside className="db-right" ref={root} aria-label="右侧栏" data-testid="right-sidebar"
    hidden={!open} style={{ width }}>
    <div className="db-right-resize" role="separator" aria-label="调整右侧栏宽度"
      aria-orientation="vertical" aria-valuemin={minSidebar} aria-valuenow={width}
      aria-valuemax={sidebarWidth(Infinity, available)} tabIndex={0}
      onKeyDown={event => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        changeWidth(width + (event.key === "ArrowLeft" ? 16 : -16));
      }}
      onPointerDown={event => {
        if (event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={event => {
        if (event.currentTarget.hasPointerCapture(event.pointerId))
          resize(sidebarWidth(root.current!.getBoundingClientRect().right - event.clientX, available));
      }}
      onLostPointerCapture={() => changeWidth(width)} />
    <div className="db-right-bar">
      {toolLabel ? <>
        <button aria-pressed={!external} onClick={() => selectTool("chat")}>对话</button>
        <button aria-pressed={external} onClick={() => selectTool("other")}>{toolLabel}</button>
      </> : <strong>对话</strong>}
      <button className="db-right-close" title="收起右侧栏" aria-label="收起右侧栏" onClick={toggle}><CloseIcon /></button>
    </div>
    {issue && <div className="db-right-notice" role="alert">{issue}</div>}
    <div className="db-right-body" ref={tools} hidden={!showTools} />
    {open && !external && (locating ?
      <div className="db-right-notice" role="status">正在定位材料…</div> : <>
      {id && <div className="db-right-bar db-right-tabs">
        <button aria-pressed={visit.local} onClick={() => setVisit({ ...visit, local: true })}>本页讨论</button>
        <button aria-pressed={!visit.local} onClick={() => setVisit({ ...visit, local: false })}>
          {temporary ? "原会话 · 临时" : "固定会话"}
        </button>
        {temporary && <button aria-label="关闭临时会话视图" title="关闭临时会话视图"
          onClick={closeVisit}><CloseIcon /></button>}
      </div>}
      {conversation ? <div className="db-right-body" ref={setHost} /> :
        <Suspense fallback={null}><PageChat {...page} /></Suspense>}
    </>)}
  </aside>;
}
