import React, { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { PageChatProps } from "../../page-chat-types.js";
import { CloseIcon, SidebarToggleIcon } from "../../icons.js";
import { computeTopTabClick } from "../right-split-dock.js";
import {
  SplitDockBottomHeader,
  SplitDockDivider,
  SplitDockDropOverlay,
  SplitVerticalIcon,
  useRightSplitDock,
} from "../RightSplitDock.js";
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

type RightTabId = "session" | "expert" | "tool";

type Props = PageChatProps & {
  visitSeq?: number;
  origin?: string | undefined;
  locating?: boolean;
  originMessageId?: string;
  dismiss?: () => void;
  onOpenSession: (id: string, messageId?: string) => void;
  toolLabel: string;
  setToolHost: (host: ToolHost | null) => void;
  revealToolSeq?: number;
};

export type ToolHost = { element: HTMLDivElement; visible: boolean };

export function RightSidebar({
  visitSeq, origin, originMessageId, locating, dismiss, toolLabel, setToolHost, revealToolSeq = 0, ...page
}: Props) {
  const root = useRef<HTMLElement>(null);
  const tools = useRef<HTMLDivElement>(null);
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const [available, measure] = useState(0);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [preferred, resize] = useState(() => Number(preference("width")) || 388);
  const width = sidebarWidth(preferred, available);
  const pinKey = "pinned." + page.topicId;
  const toolKey = "tool." + page.pageId;
  const [pinned, setPin] = useState(() => preference(pinKey));
  const [issue, warn] = useState("");
  const [expanded, expand] = useState(() => preference("open"));
  const [tool, chooseTool] = useState(() => preference(toolKey));
  const [sessionTitle, setSessionTitle] = useState<string>("");

  // 仅当新一次携带来源变化（visitSeq / origin）时初始化页签，绝不因页内切换论文/图示重置用户当前选中的对话对象。
  const visitIdentity = JSON.stringify([visitSeq, origin]);
  const [visit, setVisit] = useState({
    key: visitIdentity,
    source: origin,
    local: !origin && !pinned,
    forceChat: !!origin,
  });
  if (visitIdentity !== visit.key) {
    setVisit({
      key: visitIdentity,
      source: origin,
      local: !origin && !pinned,
      forceChat: !!origin,
    });
  }

  // 首次有有效宽度时决定默认显隐。窗口缩放只改变排版，绝不结束一次访问。
  useLayoutEffect(() => {
    const workspace = root.current!.parentElement!;
    const measureWorkspace = () => {
      const size = workspace.clientWidth;
      if (!size) return;
      if (size >= minPage + minSidebar) setDrawerOpen(false);
      measure(size);
      expand(prev => prev ?? String(size >= minPage + minSidebar));
    };
    measureWorkspace();
    const observer = new ResizeObserver(measureWorkspace);
    observer.observe(workspace);
    return () => observer.disconnect();
  }, []);

  // 仅在「从会话二次点击携带跳转（visit.source）」或「用户显式固定（pinned）」时才展示会话页签；
  // 从左栏直接进入任意插件页时绝不擅自挂载主聊天，只展示本页专家。
  const { id: sessionTabId, temporary } = sessionChoice(pinned, visit.source);
  useLayoutEffect(() => {
    if (!sessionTabId) {
      setSessionTitle("");
      return;
    }
    let alive = true;
    void window.dashbear.chat.listBotSessions(page.topicId).then(({ sessions }) => {
      if (!alive) return;
      const found = sessions.find((s) => s.sessionId === sessionTabId);
      setSessionTitle(found ? (found.role === "home" ? (found.title || "主聊天") : found.title) : "");
    }).catch(() => {});
    return () => { alive = false; };
  }, [page.topicId, sessionTabId]);

  const expertName = page.label?.replace(/^问/, "") || "本页专家";
  const sessionTabLabel = sessionTitle || (visit.source ? "原会话" : "固定会话");
  const compact = available > 0 && available < minPage + minSidebar;
  const open = compact ? drawerOpen : !!visit.source || expanded === "true";

  const tabIds = useMemo<RightTabId[]>(() => {
    const list: RightTabId[] = [];
    if (sessionTabId) list.push("session");
    list.push("expert");
    if (toolLabel) list.push("tool");
    return list;
  }, [sessionTabId, toolLabel]);

  const rawTopTab: RightTabId =
    !!toolLabel && tool === "other" && !visit.forceChat
      ? "tool"
      : !!sessionTabId && !visit.local
        ? "session"
        : "expert";

  const save = useCallback((key: string, value?: string) => {
    warn(savePreference(key, value) ? "" : "无法保存偏好，当前选择仅在本页有效。");
  }, []);

  const setTopTab = useCallback(
    (next: RightTabId) => {
      if (next === "tool" && toolLabel) {
        setVisit(prev => ({ ...prev, forceChat: false }));
        chooseTool("other");
        save(toolKey, "other");
        return;
      }
      if (next === "session" && sessionTabId) {
        setVisit(prev => ({ ...prev, local: false, forceChat: false }));
        chooseTool("chat");
        save(toolKey, "chat");
        return;
      }
      setVisit(prev => ({ ...prev, local: true, forceChat: false }));
      chooseTool("chat");
      save(toolKey, "chat");
    },
    [toolLabel, sessionTabId, save, toolKey],
  );

  const split = useRightSplitDock<RightTabId>({
    storageKey: `dashbear.splitDock.rightSidebar:${page.pageId}`,
    tabIds,
    topTab: rawTopTab,
    setTopTab,
  });

  const activeTopTab = split.resolved.topTab;
  const activeBottomTab = split.resolved.bottomTab;
  const isSplit = split.resolved.isSplit;

  // 插件显式请求聚焦检视面板（如单击图示卡片或工具栏详情按钮）：
  // 展开右侧栏；若当前未展示工具标签（既不在上半区也不在下半区）则切到工具标签，不破坏已有的上下分栏。
  const handledRevealRef = useRef(revealToolSeq);
  useEffect(() => {
    if (!revealToolSeq || revealToolSeq === handledRevealRef.current) return;
    handledRevealRef.current = revealToolSeq;
    if (!toolLabel) return;
    if (compact) setDrawerOpen(true);
    else if (!open) {
      expand("true");
      save("open", "true");
    }
    if (activeTopTab !== "tool" && activeBottomTab !== "tool") {
      setTopTab("tool");
    }
  }, [revealToolSeq, toolLabel, compact, open, activeTopTab, activeBottomTab, save, setTopTab]);

  const showTools = open && !!toolLabel && (activeTopTab === "tool" || activeBottomTab === "tool");
  const showSession = open && !!sessionTabId && !locating && (activeTopTab === "session" || activeBottomTab === "session");
  const showExpert = open && !locating && (activeTopTab === "expert" || activeBottomTab === "expert");

  // 工具首次打开后保留卷动与折叠位置。隐藏时只保留现场，不读取目录；上下互换通过 flex order 实现，绝不重载 iframe。
  const openedTools = useRef(false);
  useLayoutEffect(() => {
    if (!showTools && !openedTools.current) return;
    openedTools.current = true;
    setToolHost({ element: tools.current!, visible: showTools });
    return () => setToolHost(null);
  }, [setToolHost, showTools]);

  function pin(value?: string, unavailable = false) {
    save(pinKey, value);
    setPin(value);
    if (unavailable) closeVisit();
    else setVisit({ ...visit, source: value ? sessionTabId : origin, local: !value && !origin });
  }
  function closeVisit() {
    expand("true");
    chooseTool("chat");
    setVisit({ ...visit, source: undefined, local: true, forceChat: false });
    dismiss?.();
  }
  function toggle() {
    if (compact) { setDrawerOpen(!drawerOpen); return; }
    if (open) {
      setVisit({ ...visit, source: undefined, local: !pinned, forceChat: false });
      dismiss?.();
    }
    expand(String(!open));
    save("open", String(!open));
  }
  useLayoutEffect(() => mountSidebar({
    open, toggle,
    slot: showSession && host && sessionTabId ? {
      topicId: page.topicId, host, sessionId: sessionTabId,
      messageId: sessionTabId === origin ? originMessageId : undefined,
      pinned, pin, material: page.context, open: page.onOpenSession,
    } : undefined,
  }));

  function changeWidth(next: number) {
    const value = sidebarWidth(next, available);
    resize(value);
    save("width", String(value));
  }

  const labelForTab = (id: RightTabId): string => {
    if (id === "session") return sessionTabLabel;
    if (id === "tool") return toolLabel || "详情";
    return expertName;
  };

  const handleTabClick = (clicked: RightTabId) => {
    const next = computeTopTabClick(tabIds, activeTopTab, activeBottomTab, clicked);
    setTopTab(next.topTab);
    if (next.bottomTab !== activeBottomTab) {
      split.setBottomTab(next.bottomTab);
    }
  };

  const paneStyle = (id: RightTabId): React.CSSProperties | undefined => {
    if (!isSplit) return { order: 1, flex: "1 1 0" };
    if (activeTopTab === id) return { order: 1, flex: `${split.ratio} 1 0` };
    if (activeBottomTab === id) return { order: 4, flex: `${1 - split.ratio} 1 0` };
    return undefined;
  };

  const showUnifiedBar = tabIds.length > 1;

  return <aside className="db-right" ref={root} aria-label="右侧栏" data-testid="right-sidebar"
    hidden={!open} style={{ width }}>
    {compact && <button className="db-btn db-btn-ghost" onClick={toggle}>返回材料</button>}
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

    {showUnifiedBar && (
      <div
        className={`db-right-bar db-right-dual ${split.dropZone === "top" ? "db-split-head-drop-active" : ""}`}
        role="tablist"
        aria-label="切换右侧栏视图"
        onDragOver={split.onTopBarDragOver}
        onDrop={split.onTopBarDrop}
      >
        <div className="db-right-seg-pill">
          {tabIds.map((id) => {
            const isTop = activeTopTab === id;
            const isBottom = isSplit && activeBottomTab === id;
            const testId =
              id === "session"
                ? "right-tab-session"
                : id === "tool"
                  ? "right-tab-tool"
                  : "right-tab-expert";
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={isTop}
                aria-pressed={isTop}
                className={isBottom ? "is-bottom-docked" : undefined}
                data-testid={testId}
                title="点击切换；向下拖到侧栏下半区可上下分栏同屏查看"
                draggable={split.canSplit}
                onDragStart={(e) => split.startTabDrag(id, e, "top")}
                onDragEnd={split.endTabDrag}
                onClick={() => handleTabClick(id)}
              >
                <span className="db-right-tab-label">{labelForTab(id)}</span>
                {id === "session" && temporary && <span className="db-right-tab-tag">携带</span>}
                {isBottom && <span className="db-tab-bottom-badge">下</span>}
              </button>
            );
          })}
        </div>
        <div className="db-right-dual-ops">
          {visit.source && <button type="button" className="db-right-return" title="回到原会话页"
            onClick={() => page.onOpenSession(visit.source!, originMessageId)}>
            ← 回会话
          </button>}
          {temporary && <button type="button" className="db-right-icon-btn" title="结束本次携带，仅留本页专家"
            aria-label="结束本次携带" onClick={closeVisit}>
            <CloseIcon size={12} />
          </button>}
          <button
            type="button"
            className="db-split-toggle-btn"
            aria-pressed={isSplit}
            aria-label={isSplit ? "合并上下分栏" : "上下分栏显示"}
            title={isSplit ? "合并回单栏（也可把下半区标题拖回顶栏）" : "上下分栏同屏显示（也可直接将标签拖到下半区）"}
            data-testid="right-split-toggle"
            onClick={split.toggleSplit}
          >
            <SplitVerticalIcon size={14} />
          </button>
          {toolLabel && (
            <button type="button" className="db-right-close" title="收起右侧栏" aria-label="收起右侧栏" onClick={toggle}>
              <SidebarToggleIcon size={15} />
            </button>
          )}
        </div>
      </div>
    )}

    {issue && <div className="db-right-notice" role="alert">{issue}</div>}

    <div
      className={`db-split-body ${split.dragging ? "is-dragging-tab" : ""}`}
      ref={split.bodyRef}
      onDragOver={split.onBodyDragOver}
      onDragLeave={split.onBodyDragLeave}
      onDrop={split.onBodyDrop}
    >
      {/* 插件检视器槽位：始终稳定挂载，仅通过 hidden + flex order 在上下半区无缝切换，绝不重载 iframe */}
      <div
        className="db-right-body db-split-pane"
        data-testid="right-pane-tool"
        ref={tools}
        hidden={!showTools}
        style={paneStyle("tool")}
      />

      {open && locating && (activeTopTab !== "tool" || activeBottomTab !== "tool") && (
        <div className="db-right-notice" role="status" style={{ order: activeTopTab === "tool" ? 4 : 1 }}>
          正在定位材料…
        </div>
      )}

      {/* 原会话/固定会话槽位 */}
      {sessionTabId && (
        <div
          className="db-right-body db-split-pane"
          data-testid="right-pane-session"
          ref={setHost}
          hidden={!showSession}
          style={paneStyle("session")}
        />
      )}

      {/* 本页专家对话槽位 */}
      {open && !locating && (
        <div
          className="db-right-body db-split-pane"
          data-testid="right-pane-expert"
          hidden={!showExpert}
          style={paneStyle("expert")}
        >
          <Suspense fallback={null}>
            <PageChat {...page} visible={page.visible && showExpert} />
          </Suspense>
        </div>
      )}

      {isSplit && activeBottomTab && (
        <>
          <SplitDockDivider
            containerRef={split.bodyRef}
            ratio={split.ratio}
            onRatioChange={split.setRatio}
            order={2}
          />
          <SplitDockBottomHeader
            tabId={activeBottomTab}
            label={labelForTab(activeBottomTab)}
            onStartDrag={split.startTabDrag}
            onEndDrag={split.endTabDrag}
            onSwap={split.swapPanes}
            onMerge={() => split.mergeToTop(false)}
            order={3}
          />
        </>
      )}

      <SplitDockDropOverlay
        zone={split.dropZone}
        label={split.dragging ? labelForTab(split.dragging.tabId) : undefined}
      />
    </div>
  </aside>;
}
