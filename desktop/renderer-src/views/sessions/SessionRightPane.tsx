import { windows, winItem, useWindows } from "../../windows/manager.js";
import { WindowGrip } from "../../windows/controls.js";
import { pluginLabel } from "../../plugin-labels.js";
import { usePaneWidth } from "./pane-width.js";
import React, { lazy, Suspense, useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ImageReader, PdfReader } from "@dashbear/document-kit";
import { clickedMarkdownHref } from "@dashbear/document-kit/markdown";
import { focusPaneLocation, usePaneSurface, usePaneTarget, useReadingHeading } from "./PaneLocation.js";
import type { ChatSession } from "../../chat-types.js";
import type { TopicRecord } from "../../types.js";
import {
  ActivityIcon,
  ArrowRightIcon,
  ExternalLinkIcon,
  FileIcon,
  FileTextIcon,
  RefreshIcon,
  TerminalIcon,
} from "../../icons.js";
import { requestLink } from "../../links.js";
import { revealAnchor } from "../../document-link.js";
import { dirty, sessionEditableFilesFor } from "../file-editors.js";
import { RoleIcon } from "../RoleUI.js";
import { topicImageUrl, TopicMarkdown } from "../TopicMarkdown.js";
import { compareWorkersStable, providers, sessionDisplayState } from "./logic.js";
import {
  isPluginTab,
  openPaneTab,
  closePaneTab,
  movePaneTab,
  type SessionPaneSnapshot,
  getSessionPaneSnapshot,
  patchSessionPaneSnapshot,
  subscribeSessionPane,
  type ArtifactTabItem,
  type PaneTab,
} from "./session-pane-bus.js";
import { paneTabInfo, SessionPaneLauncher, SessionPaneTabs } from "./SessionPaneTabs.js";
import { webAddress, searchAddress, type WebTab } from "../browser/navigation.js";
import { computeTopTabClick } from "../right-split-dock.js";
import {
  SplitDockBottomHeader,
  SplitDockDivider,
  SplitDockDropOverlay,
  SplitVerticalIcon,
  useRightSplitDock,
} from "../RightSplitDock.js";
import SessionConsole from "../SessionConsole.js";
import { isTopicPage, TopicPane, TopicPaneOutlet } from "./TopicPane.js";
import "./session-right-pane.css";
import { ExpandedPreview } from "../interactive/InlinePreview.js";
import { previewKey } from "../interactive/preview.js";

const TopicFilesView = lazy(() => import("../TopicFilesView.js").then((m) => ({ default: m.TopicFilesView })));
const BrowserPanels = lazy(() => import("../browser/BrowserPanels.js"));
const BrowserTools = lazy(() => import("../browser/BrowserTools.js"));

export type { PaneTab };

interface Props {
  active: boolean;
  primarySession?: boolean;
  topic: TopicRecord;
  session: Pick<ChatSession, "sessionId">;
  sessions?: ChatSession[];
  open: boolean;
  onToggleOpen: (next: boolean) => void;
  refreshToken: number;
  onSelectSession?: (sessionId: string, anchor?: string) => void;
  onOpenRunPage: (runId: string, docPath?: string) => void;
  maximized: boolean;
  onMaximize: (next: boolean) => void;
  onOpenPluginPage: (item: ArtifactTabItem) => void;
  onNotify: (message: string, error?: boolean) => void;
}

function relativeTime(iso?: string | number): string {
  if (!iso) return "";
  const ts = typeof iso === "number" ? iso : Date.parse(iso);
  const diff = Date.now() - ts;
  if (!Number.isFinite(diff) || diff < 0) return "刚刚";
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) return "刚刚";
  if (mins < 60) return `${mins}分前`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}时前`;
  const days = Math.floor(hours / 24);
  return `${days}天前`;
}

function sessionPrimaryRunId(s: ChatSession): string | undefined {
  return s.currentRunId || s.runId || s.linkedRunId || s.runIds?.[0] || s.linkedRuns?.[0]?.id;
}

export function SessionRightPane({
  active,
  primarySession = true,
  topic,
  session,
  sessions = [],
  open,
  onToggleOpen,
  refreshToken,
  onSelectSession,
  onOpenRunPage,
  maximized,
  onMaximize,
  onOpenPluginPage,
  onNotify,
}: Props) {
  const pane = React.useContext(TopicPane);
  // Workbench keys the pane by session. Every writer, including late callbacks,
  // stays bound to the original editor group and layout.
  const sessionId = session.sessionId;
  useWindows();
  const item = winItem(topic, "pane", sessions.find(s => s.sessionId === sessionId) ?? session);
  const detached = windows.get(item.key);
  const owner = windows.paneOwner(topic.id, sessionId);
  const accepts = (source?: string) => {
    const focused = source ?? windows.focusedSession(topic.id);
    return focused ? focused === sessionId : primarySession;
  };
  const editors = sessionEditableFilesFor(topic.id, sessionId);
  useSyncExternalStore(editors.subscribe, editors.snapshot);
  const hasDirtyFiles = editors.tabs.some(dirty);
  const [view, setView] = useState(() => getSessionPaneSnapshot(topic.id, sessionId));
  const update = useCallback((patch: Partial<SessionPaneSnapshot>) => {
    setView(patchSessionPaneSnapshot(topic.id, sessionId, patch));
  }, [topic.id, sessionId]);
  const { tab, openTabs, bottomTab, splitRatio, fileTreeOpen, artifacts, shellId, pages } = view;
  const filePath = editors.tabs.some(t => t.path === view.filePath) ? view.filePath : editors.tabs[0]?.path ?? "";
  const [newTab, setNewTab] = useState(false);
  const picking = !tab || newTab;
  const [fileAnchor, setFileAnchor] = useState<{ seq: number; value: string }>();
  const [fileRevealSeq, setFileRevealSeq] = useState(0);
  const [boardSeq, setBoardSeq] = useState(0);
  const setShellId = useCallback((next: string | null) => update({ shellId: next }), [update]);
  const split = useRightSplitDock<PaneTab>({
    storageKey: `dashbear.splitDock.sessionPane:${topic.id}:${sessionId}`,
    tabIds: openTabs,
    // The placeholder is never rendered or saved while the tab set is empty.
    topTab: tab ?? "board",
    setTopTab: next => update({ tab: next }),
    bottomTabOverride: bottomTab,
    ratioOverride: splitRatio,
    onPersist: (next, ratio) => update({ bottomTab: next, splitRatio: ratio }),
  });
  const activeBottomTab = split.resolved.bottomTab;
  const isSplit = split.resolved.isSplit;
  const primary = picking || !tab ? "new" : tab;
  const lower = !picking && isSplit ? activeBottomTab : null;
  const size = usePaneWidth(open && active);
  usePaneSurface({ topicId: topic.id, sessionId }, active && (owner?.visible ?? windows.mainVisible()), open ? primary : null, open ? lower : null);
  const focusPanel = useRef<PaneTab | null>(null);
  React.useLayoutEffect(() => {
    if (!open) setNewTab(false);
    const target = focusPanel.current;
    focusPanel.current = null;
    if (target && open && lower) focusPaneLocation({ topicId: topic.id, sessionId }, target);
  }, [open, view, lower, topic.id, sessionId]);

  // Links and page navigation both reveal an existing target in place.
  // Only an explicit tab click swaps an already visible lower pane.
  const reveal = useCallback((id: PaneTab, patch: Partial<SessionPaneSnapshot> = {}) => {
    const current = getSessionPaneSnapshot(topic.id, sessionId);
    focusPanel.current = id;
    update({ ...openPaneTab(current, id), ...patch });
    setNewTab(false);
    onToggleOpen(true);
  }, [topic.id, sessionId, update, onToggleOpen]);

  const openFile = useCallback((path: string, anchor?: string, record = true) => {
    editors.open(path);
    setFileRevealSeq(n => n + 1);
    setFileAnchor(prev => anchor ? { seq: (prev?.seq ?? 0) + 1, value: anchor } : undefined);
    reveal("files", { filePath: path });
    if (record) pane.select("files", path);
  }, [editors, reveal, pane]);

  const newPage = useCallback((query: string) => {
    const url = webAddress(query) || searchAddress(query);
    if (!url) return onNotify("请输入有效的 HTTP 或 HTTPS 网址", true);
    pane.cancelPending();
    const page: WebTab = {
      id: `web:${crypto.randomUUID()}`, url, title: new URL(url).hostname,
    };
    const current = getSessionPaneSnapshot(topic.id, sessionId);
    reveal(page.id, { pages: [...current.pages, page] });
    pane.select("sessions");
  }, [topic.id, sessionId, reveal, pane, onNotify]);

  const updatePage = useCallback((next: WebTab) => {
    const current = getSessionPaneSnapshot(topic.id, sessionId).pages;
    const item = current.find(p => p.id === next.id);
    if (!item || (next.url === item.url && next.title === item.title && !item.restore && !item.section)) return;
    update({ pages: current.map(p => p === item ? next : p) });
  }, [topic.id, sessionId, update]);

  const showLauncher = useCallback(() => {
    pane.cancelPending();
    setNewTab(true);
    onToggleOpen(true);
  }, [pane, onToggleOpen]);
  useEffect(() => {
    if (!active) return;
    const window = owner?.child ?? globalThis.window;
    const document = window.document;
    const shortcut = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.altKey || e.shiftKey || !(e.ctrlKey || e.metaKey) ||
          e.key.toLowerCase() !== "t" || document.querySelector('[aria-modal="true"]')) return;
      e.preventDefault();
      showLauncher();
      document.querySelector<HTMLInputElement>(".srp-search")?.focus();
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [active, showLauncher, owner]);

  React.useLayoutEffect(() => {
    const request = pane.request;
    if (!active || !request || !(request.preview ? request.preview.sessionId === sessionId : accepts(request.sessionId)) || !request.take()) return;
    const { page, path, anchor } = request;
    if (page === "sessions") {
      if (request.preview) {
        const { sessionId: owner, id } = request.preview;
        if (owner === sessionId && artifacts.some(a => a.id === id)) reveal(`artifact:${id}`);
      } else if (open) onToggleOpen(false);
    } else if (page === "files" && path) {
      openFile(path, anchor, false);
    } else if (page === "overview") {
      reveal("board");
    } else {
      reveal(page);
    }
  }, [pane.request, open, reveal, openFile, onToggleOpen, sessionId, artifacts]);

  React.useLayoutEffect(() => subscribeSessionPane(req => {
    if (!active || req.topicId !== topic.id) return;
    if (req.kind !== "interactive" && req.kind !== "quote-preview" && !accepts(req.sourceSessionId)) return;
    switch (req.kind) {
      case "interactive":
        if (req.source.topicId !== topic.id || req.source.sessionId !== sessionId) return;
        req.accepted();
        pane.cancelPending();
        reveal("interactive", { interactive: req.source });
        pane.select("sessions");
        break;
      case "web":
        if (active && webAddress(req.url)) {
          req.accepted?.();
          newPage(req.url);
        }
        break;
      case "file":
        openFile(req.path, req.anchor);
        break;
      case "artifact": {
        const previous = getSessionPaneSnapshot(topic.id, sessionId).artifacts;
        reveal(`artifact:${req.item.id}`, {
          artifacts: [...previous.filter(item => item.id !== req.item.id), req.item],
        });
        break;
      }
      case "board":
      case "terminal":
        reveal(req.kind);
    }
    req.onReveal?.();
  }), [topic.id, sessionId, openFile, reveal, active, newPage, update, pane]);

  if (!open && !pages.length) return null;

  const cancelPicker = () => {
    setNewTab(false);
    if (!tab) onToggleOpen(false);
  };
  const recordTab = (id: PaneTab) => {
    const page = id === "board" ? "overview" : isTopicPage(id) ? id : "sessions";
    pane.select(page, page === "files" ? filePath : undefined);
  };
  const choose = (id: PaneTab) => {
    setNewTab(false);
    if (!tab || !openTabs.includes(id)) {
      update(openPaneTab(view, id));
    } else {
      const next = computeTopTabClick(openTabs, tab, activeBottomTab, id);
      update({ tab: next.topTab, bottomTab: next.bottomTab });
    }
    recordTab(id);
  };
  const close = (id: PaneTab) => {
    pane.cancelPending();
    const next = closePaneTab(view, id);
    update({
      ...next,
      ...(id === "interactive" ? { interactive: undefined } : {}),
      ...(id.startsWith("artifact:") ? { artifacts: artifacts.filter(a => `artifact:${a.id}` !== id) } : {}),
      ...(id.startsWith("web:") ? { pages: pages.filter(page => page.id !== id) } : {}),
    });
    if (!next.tab && !newTab) onToggleOpen(false);
    if (tab === id) {
      if (next.tab) recordTab(next.tab);
      else pane.select("sessions");
    }
  };

  const bottomInfo = activeBottomTab && paneTabInfo(activeBottomTab, artifacts, pages, pane.plugins);

  const renderPanel = (panelTab: PaneTab) => {
    if (panelTab === "interactive") {
      const source = view.interactive;
      if (!active || !source || source.sessionId !== sessionId || source.topicId !== topic.id) return null;
      return <ExpandedPreview key={previewKey(source)} source={source} onReturn={() => {
        close("interactive");
        if (maximized) onMaximize(false);
        onSelectSession?.(sessionId, source.messageId);
      }} />;
    }
    if (isPluginTab(panelTab)) {
      const plugin = pane.plugins.find(p => p.manifest.id === panelTab.split(":")[1]);
      if (!plugin?.enabled) {
        return <div className="db-empty" role="status">工具不可用，请检查插件管理中的挂载状态。</div>;
      }
      if (plugin.loadError) return <div className="db-empty" role="status">{plugin.loadError}</div>;
      return <TopicPaneOutlet key={panelTab} page={panelTab} label={plugin.manifest.displayName} />;
    }
    if (panelTab === "tasks" || panelTab === "reports" || panelTab === "git") {
      return <TopicPaneOutlet page={panelTab} />;
    }
    if (panelTab === "board") {
      return (
        <TopicSummary
          topic={topic}
          sessions={sessions}
          refreshToken={refreshToken + boardSeq}
          onSelectSession={onSelectSession}
          onRefresh={() => setBoardSeq((n) => n + 1)}
          onOpenRunPage={onOpenRunPage}
        />
      );
    }
    if (panelTab === "files") {
      return (
        <div className="srp-files-wrap" data-reply-source="文件">
          <Suspense fallback={<div className="db-empty">正在打开文件工作区…</div>}>
            <TopicFilesView
              topic={topic}
              visible={open && !picking && (tab === "files" || activeBottomTab === "files")}
              refreshToken={refreshToken}
              path={filePath}
              onNavigate={(p, mode) => { setFileAnchor(undefined); update({ filePath: p }); pane.navigateFile(p, mode); }}
              onToast={onNotify}
              embedded={{
                editors,
                treeOpen: fileTreeOpen,
                onToggleTree: () => update({ fileTreeOpen: !fileTreeOpen }),
                anchor: fileAnchor,
                revealSeq: fileRevealSeq,
              }}
            />
          </Suspense>
        </div>
      );
    }
    if (panelTab === "terminal") {
      return (
        <EmbeddedTerminalTab
          topic={topic}
          shellId={shellId}
          onShellId={setShellId}
          onNotify={onNotify}
        />
      );
    }
    const art = panelTab.startsWith("artifact:")
      ? artifacts.find((x) => `artifact:${x.id}` === panelTab)
      : undefined;
    if (art) {
      return (
        <ArtifactPreviewTab
          key={art.id}
          topic={topic}
          item={art}
          refreshToken={refreshToken}
          onOpenPluginPage={onOpenPluginPage}
          onOpenFile={openFile}
          onNotify={onNotify}
        />
      );
    }
    return null;
  };

  return (
    <>
      <div
        role="separator"
        aria-label="调整工作区侧栏宽度"
        aria-orientation="vertical"
        ref={size.separator}
        title="拖动调整宽度，双击或按 Home 恢复右栏默认宽度"
        aria-valuemin={size.min}
        aria-valuemax={size.max}
        aria-valuenow={size.width}
        aria-valuetext={size.width + " 像素"}
        onDoubleClick={() => size.resize()}
        className="srp-resize"
        style={open ? undefined : { display: "none" }}
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === "Home") size.resize();
          else if (e.key === "ArrowLeft") size.resize(size.width + 32);
          else if (e.key === "ArrowRight") size.resize(size.width - 32);
          else return;
          e.preventDefault();
        }}
        onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
        onPointerMove={(e) => {
          if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
          const parent = e.currentTarget.closest(".bc");
          if (!parent) return;
          const rect = parent.getBoundingClientRect();
          if (rect.width > 0) size.resize(rect.right - e.clientX);
        }}
      />
      <aside data-pane-topic={topic.id} data-pane-session={sessionId} className={open ? `srp ${maximized ? "is-maximized" : ""}` : undefined} aria-label="会话工作区侧栏"
        data-testid={open ? "session-right-pane" : undefined} style={{ width: size.width || undefined, display: open ? undefined : "none" }}>
        {open && <div
          className={`srp-head ${split.dropZone === "top" ? "db-split-head-drop-active" : ""}`}
          onDragOver={split.onTopBarDragOver}
          onDrop={split.onTopBarDrop}
        >
          <SessionPaneTabs
            plugins={pane.plugins} ids={openTabs} top={tab} bottom={activeBottomTab} picking={picking}
            artifacts={artifacts} pages={pages}
            onChoose={choose} onCancel={cancelPicker} onClose={close}
            onNew={showLauncher}
            onMove={(id, index) => update(movePaneTab(view, id, index))}
            split={split}
          />
          {picking && <Suspense fallback={null}>
            <BrowserTools topicId={topic.id} onNewTab={newPage} notify={onNotify} />
          </Suspense>}
          {!picking && split.canSplit && (
            <button
              type="button"
              className="db-split-toggle-btn srp-split-toggle"
              aria-pressed={isSplit}
              aria-label={isSplit ? "合并上下分栏" : "上下分栏显示"}
              title={isSplit ? "合并回单栏（也可把下半区标题拖回顶栏）" : "上下分栏显示（也可直接把任意标签拖到下半区）"}
              data-testid="srp-split-toggle"
              onClick={split.toggleSplit}
            >
              <SplitVerticalIcon size={14} />
            </button>
          )}
          {windows.available && !detached && sessions.some(s => s.sessionId === sessionId && !s.archived) &&
            <WindowGrip item={item} />}
          {!detached && <button type="button" className="db-split-toggle-btn srp-maximize" data-testid="srp-maximize"
            aria-label={maximized ? "取消最大化" : "最大化侧栏"} title={maximized ? "取消最大化" : "最大化侧栏"}
            aria-pressed={maximized} onClick={() => onMaximize(!maximized)}>
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4">
              <path d={maximized ? "M2 6h4V2m4 0v4h4M2 10h4v4m4 0v-4h4" : "M2 6V2h4m4 0h4v4M2 10v4h4m4 0h4v-4"} />
            </svg>
          </button>}
        </div>}

        {open && picking && (
          <SessionPaneLauncher
            topicId={topic.id} plugins={pane.plugins} artifacts={artifacts} onNotify={onNotify}
            ids={openTabs} hasDirtyFiles={hasDirtyFiles} files={editors.tabs.map(t => t.path)}
            onChoose={choose} onFile={openFile} onWeb={newPage} onCancel={cancelPicker}
          />
        )}
          <div
            style={picking || !open ? { display: "none" } : undefined}
            className={`srp-body db-split-body ${split.dragging ? "is-dragging-tab" : ""}`}
            ref={split.bodyRef}
            onDragOver={split.onBodyDragOver}
            onDragLeave={split.onBodyDragLeave}
            onDrop={split.onBodyDrop}
          >
            {pages.length > 0 && active && (open || !pages.every(page => page.restore)) && (
              <Suspense fallback={null}>
                <BrowserPanels pages={pages} topicId={topic.id}
                  top={open && !picking ? tab : null} bottom={open && !picking ? activeBottomTab : null}
                  ratio={split.ratio} onPage={updatePage} onNewTab={newPage} onClose={close}
                  onNew={showLauncher} notify={onNotify} />
              </Suspense>
            )}
            {open && !picking && tab && !tab.startsWith("web:") && <div
              className="db-split-pane"
              id={`srp-panel-${tab}`} role="tabpanel" aria-labelledby={`srp-label-${tab}`}
              data-testid="srp-pane-top"
              style={{ flex: isSplit ? `${split.ratio} 1 0` : "1 1 0" }}
            >
              {renderPanel(tab)}
            </div>}

            {open && !picking && isSplit && activeBottomTab && bottomInfo && (
              <>
                <SplitDockDivider
                  containerRef={split.bodyRef}
                  ratio={split.ratio}
                  onRatioChange={split.setRatio}
                />
                <SplitDockBottomHeader
                  tabId={activeBottomTab}
                  label={bottomInfo.label}
                  icon={<bottomInfo.Icon size={12} />}
                  onStartDrag={split.startTabDrag}
                  onEndDrag={split.endTabDrag}
                  onSwap={split.swapPanes}
                  onMerge={() => split.mergeToTop(false)}
                />
                {!activeBottomTab.startsWith("web:") && <div
                  className="db-split-pane"
                  tabIndex={-1} role="region"
                  id={`srp-panel-${activeBottomTab}`} aria-labelledby={`srp-label-${activeBottomTab}`}
                  data-testid="srp-pane-bottom"
                  style={{ flex: `${1 - split.ratio} 1 0` }}
                >
                  {renderPanel(activeBottomTab)}
                </div>}
              </>
            )}

            <SplitDockDropOverlay
              zone={split.dropZone}
              label={split.dragging ? paneTabInfo(split.dragging.tabId, artifacts, pages, pane.plugins).label : undefined}
            />
          </div>
      </aside>
    </>
  );
}

function TopicSummary({
  topic, sessions, refreshToken, onSelectSession, onRefresh, onOpenRunPage,
}: {
  topic: TopicRecord;
  sessions: ChatSession[];
  refreshToken: number;
  onSelectSession: Props["onSelectSession"];
  onRefresh: () => void;
  onOpenRunPage: Props["onOpenRunPage"];
}) {
  const [totals, setTotals] = useState<{ total?: number; recent?: number }>({});

  useEffect(() => {
    let alive = true;
    // 概览只用全课题统计。任务列表和文档由任务页按需读取。
    void window.dashbear.listRuns({ topicId: topic.id, limit: 1 }).then(res => {
      if (alive) setTotals(res.stats);
    }).catch(() => {
      if (alive) setTotals({});
    });
    return () => { alive = false; };
  }, [topic.id, refreshToken]);

  const activeSessions = sessions.filter((s) => !s.archived && s.role !== "worker");
  const liveWorkingSessions = activeSessions
    .filter((s) => {
      const kind = sessionDisplayState(s).kind;
      return kind === "running" || kind === "asking_bot" || kind === "needs_you";
    })
    .sort(compareWorkersStable);
  const replyingCount = liveWorkingSessions.filter((s) => {
    const kind = sessionDisplayState(s).kind;
    return kind === "running" || kind === "asking_bot";
  }).length;
  const waitingCount = liveWorkingSessions.filter((s) => sessionDisplayState(s).needsUserAttention).length;

  return (
    <div className="srp-board" data-testid="session-run-board">
      <div className="srp-board-hero">
        <div className="srp-board-hero-top">
          <div className="srp-board-title">
            <strong data-testid="overview-topic-title" title={topic.title}>{topic.title}</strong>
            {replyingCount > 0 ? (
              <span className="srp-live-badge is-live">
                <i />
                {replyingCount} 个动工中
              </span>
            ) : waitingCount > 0 ? (
              <span className="srp-live-badge is-warn">
                <i />
                {waitingCount} 个待确认
              </span>
            ) : (
              <span className="srp-board-sub">课题概览</span>
            )}
          </div>
          <div className="srp-board-actions">
            <button
              type="button"
              className="srp-icon-btn"
              title="刷新课题概览"
              aria-label="刷新课题概览"
              onClick={onRefresh}
            >
              <RefreshIcon size={13} />
            </button>
            <button type="button" className="srp-ghost-btn" onClick={() => onOpenRunPage("")}>
              <ExternalLinkIcon size={12} />任务页
            </button>
          </div>
        </div>

        <div className="srp-run-stats">任务 {totals.total ?? "—"} · 近 7 天有活动 {totals.recent ?? "—"}</div>
      </div>

      {(() => {
        const pendingDecisions = sessions.filter((s) => !s.archived && Boolean(s.pendingDecision));
        if (!pendingDecisions.length) return null;
        return (
          <section className="srp-decision-box" aria-label="待你决策">
            <div className="srp-decision-head">
              <span className="srp-dot-warn" aria-hidden="true" />
              <span>待你决策</span>
              <span className="srp-section-count">{pendingDecisions.length}</span>
            </div>
            <div className="srp-decision-list">
              {pendingDecisions.map((s) => {
                const dec = s.pendingDecision!;
                return (
                  <button
                    key={dec.decisionId}
                    type="button"
                    className="srp-decision-item"
                    title={`${dec.title}：${dec.question}`}
                    onClick={() => onSelectSession?.(s.sessionId, dec.messageId)}
                  >
                    <div className="srp-decision-item-top">
                      <strong>{dec.title}</strong>
                      <span>{relativeTime(dec.createdAt)}</span>
                    </div>
                    <p className="srp-decision-item-q">{dec.question}</p>
                  </button>
                );
              })}
            </div>
          </section>
        );
      })()}

      {liveWorkingSessions.length > 0 && (
        <section className="srp-radar" aria-label="实时动工会话">
          <div className="srp-radar-head">
            <ActivityIcon size={13} />
            <span>正在动工</span>
            <span className="srp-section-count">{liveWorkingSessions.length}</span>
          </div>
          <div className="srp-radar-list">
            {liveWorkingSessions.map((s) => {
              const st = sessionDisplayState(s);
              const targetRunId = sessionPrimaryRunId(s);
              const runTitle = s.linkedRuns?.find(run => run.id === targetRunId)?.title;
              return (
                <div key={s.sessionId} className="srp-radar-row">
                  <button
                    type="button"
                    className="srp-radar-main"
                    onClick={() => onSelectSession?.(s.sessionId)}
                  >
                    <RoleIcon icon={s.roleIcon} name={s.roleName} size={18} />
                    <div className="srp-radar-info">
                      <span className="srp-radar-name">{s.title}</span>
                      <span className="srp-radar-meta">
                        {runTitle ? `在「${runTitle}」` : s.assignment || providers[s.provider]}
                      </span>
                    </div>
                    <span className={`srp-worker-state ${st.cls}`}>
                      <i />
                      {st.label}
                    </span>
                  </button>
                  {targetRunId && (
                    <button
                      type="button"
                      className="srp-radar-run-btn"
                      title={`在任务页打开「${runTitle || s.title}」`}
                      onClick={() => onOpenRunPage(targetRunId)}
                    >
                      <ArrowRightIcon size={12} />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      <TopicPaneOutlet page="overview" />
    </div>
  );
}

function EmbeddedTerminalTab({
  topic,
  shellId,
  onShellId,
  onNotify,
}: {
  topic: TopicRecord;
  shellId: string | null;
  onShellId: (id: string | null) => void;
  onNotify: (message: string, error?: boolean) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [checked, setChecked] = useState(false);
  const initialShell = useRef(shellId);

  useEffect(() => {
    let alive = true;
    void window.dashbear
      .desk("list", { topic: topic.id })
      .then((list: any[]) => {
        if (!alive) return;
        const shells = Array.isArray(list) ? list.filter(s => s.kind === "shell" && !s.archived) : [];
        const found = shells.find(s => s.id === initialShell.current) ?? shells[0];
        onShellId(found?.id ?? null);
      })
      .catch(() => { if (alive) onShellId(null); })
      .finally(() => {
        if (alive) setChecked(true);
      });
    return () => {
      alive = false;
    };
  }, [topic.id, onShellId]);

  async function startShell() {
    if (busy) return;
    setBusy(true);
    try {
      const { id } = await window.dashbear.desk("create", { topic: topic.id, kind: "shell" });
      onShellId(id);
    } catch (e) {
      onNotify(e instanceof Error ? e.message : String(e), true);
    } finally {
      setBusy(false);
    }
  }

  if (!checked || !shellId) {
    return (
      <div className="srp-terminal-empty" data-testid="session-terminal-empty">
        <TerminalIcon size={28} />
        <strong>课题终端</strong>
        <span>在当前课题目录中直接运行命令，不打断左侧对话。</span>
        <button type="button" className="db-btn db-btn-primary" disabled={busy || !checked} onClick={() => void startShell()}>
          {busy ? "正在启动终端…" : "打开课题终端"}
        </button>
      </div>
    );
  }

  return (
    <div className="srp-terminal-wrap" data-testid="session-terminal-pane">
      <SessionConsole
        key={`${topic.id}:${shellId}`}
        topic={topic.id}
        id={shellId}
        onExit={() => onShellId(null)}
      />
    </div>
  );
}

/* 插件产物轻预览、档案 README 和工作区文件 */
function ArtifactPreviewTab({
  topic,
  item,
  refreshToken,
  onOpenPluginPage,
  onOpenFile,
  onNotify,
}: {
  topic: TopicRecord;
  item: ArtifactTabItem;
  refreshToken: number;
  onOpenPluginPage: Props["onOpenPluginPage"];
  onOpenFile: (relativePath: string) => void;
  onNotify: (message: string, error?: boolean) => void;
}) {
  const { preview } = item;
  const markdownRoot = useRef<HTMLDivElement>(null);
  const [subTab, setSubTab] = useState<"preview" | "readme" | "files">("preview");
  const [imagePath, setImagePath] = useState(preview.kind === "image" ? preview.path : "");
  const [mdText, setMdText] = useState(preview.kind === "markdown" ? (preview.markdown ?? "") : "");
  const [workspace, setWorkspace] = useState<import("../../types.js").ArtifactWorkspaceDetail | null>(null);
  const [readmeText, setReadmeText] = useState<string | null>(null);
  const [pdf, setPdf] = useState<{ source: typeof preview; page: number }>();
  const show = workspace ? subTab : "preview";
  const heading = useReadingHeading(markdownRoot,
    show === "preview" && preview.kind === "markdown" ? item.id : undefined, mdText);
  const variant = preview.kind === "image" ? preview.variants?.find(v => v.path === imagePath) : null;
  const pluginName = pluginLabel(item.pluginId, item.pluginName);
  usePaneTarget(topic.id, `artifact:${item.id}`, true, {
    title: pluginName + " · " + preview.title,
    // 档案和文件列表描述磁盘入口。预览描述原插件对象，不能把生成摘要的来源文件当作对象。
    key: show === "preview" ? item.key : undefined,
    objectType: item.pluginId + "/" + item.objectKind,
    path: show === "readme" ? workspace?.readmePath : show === "files" ? workspace?.relativeDir
      : item.path || (item.key ? undefined : preview.path),
    anchor: show === "readme" ? "档案" : show === "files" ? "工作区文件"
      : preview.kind === "pdf" ? "第 " + (pdf?.source === preview ? pdf.page : preview.page || 1) + " 页"
      : preview.kind === "image" ? variant?.name : heading || preview.anchor,
  });
  const [wsFiles, setWsFiles] = useState<{ relativePath: string; isDirectory?: boolean }[]>([]);

  useEffect(() => {
    setSubTab("preview");
  }, [item]);

  useEffect(() => {
    if (preview.kind !== "markdown" || subTab !== "preview" || !mdText) return;
    const anchor = item.anchor || preview.anchor;
    if (anchor) revealAnchor(markdownRoot.current, anchor, onNotify);
  }, [item, preview, subTab, mdText, onNotify]);

  useEffect(() => {
    if (preview.kind === "image") setImagePath(preview.path);
  }, [preview]);

  useEffect(() => {
    if (typeof window.dashbear.resolveArtifactWorkspace !== "function") return;
    if (!item.key && !item.path) return;
    let alive = true;
    void window.dashbear
      .resolveArtifactWorkspace({
        topicId: topic.id,
        pluginId: item.pluginId,
        kind: item.objectKind,
        key: item.key || "",
        ...(item.path ? { path: item.path } : {}),
      })
      .then((res) => {
        if (alive && res) setWorkspace(res);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [topic.id, item.pluginId, item.objectKind, item.key, item.path, refreshToken]);

  useEffect(() => {
    if (subTab !== "readme" || !workspace?.readmePath) return;
    let alive = true;
    setReadmeText(null);
    void window.dashbear
      .readTopicFile({ topicId: topic.id, relativePath: workspace.readmePath, full: true })
      .then((res) => {
        if (alive) setReadmeText(res?.content ?? "");
      })
      .catch(() => {
        if (alive) setReadmeText("");
      });
    return () => {
      alive = false;
    };
  }, [subTab, topic.id, workspace?.readmePath, refreshToken]);

  useEffect(() => {
    if (subTab !== "files" || !workspace?.relativeDir) return;
    let alive = true;
    const base = workspace.relativeDir.replace(/\/+$/, "");
    void (async () => {
      try {
        const top = await window.dashbear.listTopicFiles({ topicId: topic.id, relativePath: base });
        const collected: { relativePath: string }[] = [];
        const dirs: string[] = [];
        for (const entry of Array.isArray(top) ? top : []) {
          if (!entry?.name || entry.link) continue;
          const rel = `${base}/${entry.name}`;
          if (entry.directory) dirs.push(rel);
          else collected.push({ relativePath: rel });
        }
        await Promise.all(
          dirs.slice(0, 12).map(async (dirRel) => {
            try {
              const sub = await window.dashbear.listTopicFiles({ topicId: topic.id, relativePath: dirRel });
              for (const child of Array.isArray(sub) ? sub : []) {
                if (!child?.name || child.directory || child.link) continue;
                collected.push({ relativePath: `${dirRel}/${child.name}` });
              }
            } catch {}
          }),
        );
        collected.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
        if (alive) setWsFiles(collected);
      } catch {
        if (alive) setWsFiles([]);
      }
    })();
    return () => {
      alive = false;
    };
  }, [subTab, topic.id, workspace?.relativeDir, refreshToken]);

  useEffect(() => {
    if (preview.kind !== "markdown") return;
    if (preview.markdown !== undefined) {
      setMdText(preview.markdown);
      return;
    }
    if (!preview.path) return;
    let alive = true;
    void window.dashbear
      .readTopicFile({ topicId: topic.id, relativePath: preview.path, full: true })
      .then((res) => {
        if (alive) setMdText(res.content ?? "");
      })
      .catch((e) => {
        if (alive) onNotify(String(e), true);
      });
    return () => {
      alive = false;
    };
  }, [topic.id, preview, refreshToken, onNotify]);

  return (
    <div className="srp-artifact-body" data-testid="session-artifact-preview">
      <div className="srp-detail-bar">
        <span className="srp-chip is-change">{pluginName}</span>
        <span className="srp-detail-title" title={preview.title}>{preview.title}</span>
        <button type="button" className="srp-ghost-btn" onClick={() => onOpenPluginPage(
          preview.kind === "pdf" && pdf?.source === preview ? { ...item, page: pdf.page } : item,
        )}>
          <ExternalLinkIcon size={12} />在{pluginName}打开
        </button>
      </div>
      {workspace && (
        <div className="srp-variant-bar" role="tablist" aria-label="产物工作区视图">
          <button
            type="button"
            role="tab"
            aria-selected={subTab === "preview"}
            className={`srp-ghost-btn ${subTab === "preview" ? "is-active" : ""}`}
            onClick={() => setSubTab("preview")}
          >
            预览
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === "readme"}
            className={`srp-ghost-btn ${subTab === "readme" ? "is-active" : ""}`}
            onClick={() => setSubTab("readme")}
          >
            档案 README
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === "files"}
            className={`srp-ghost-btn ${subTab === "files" ? "is-active" : ""}`}
            onClick={() => setSubTab("files")}
          >
            工作区文件
          </button>
        </div>
      )}
      {subTab === "readme" && workspace ? (
        <div className="srp-detail-scroll">
          <div className="srp-detail-bar" style={{ paddingInline: 0, borderBottom: 0 }}>
            <span className="srp-panel-muted" title={workspace.readmePath}>{workspace.readmePath}</span>
            <button type="button" className="srp-mini-btn" onClick={() => onOpenFile(workspace.readmePath)}>
              编辑 README
            </button>
          </div>
          {readmeText === null ? (
            <div className="srp-empty-card">正在读取产物档案…</div>
          ) : !readmeText.trim() ? (
            <div className="srp-empty-card">该产物尚未生成 README.md 演进档案，点击右上角「编辑 README」或由 AI 下次更新产物时自动补齐。</div>
          ) : (
            <TopicMarkdown
              workspaceRoot={topic.workspaceRoot}
              path={workspace.readmePath}
              topicId={topic.id}
              text={readmeText}
              visible
              follow={(e) => {
                const href = clickedMarkdownHref(e);
                if (href) requestLink({ topicId: topic.id, href, workspaceRoot: topic.workspaceRoot, docPath: workspace.readmePath });
              }}
            />
          )}
        </div>
      ) : subTab === "files" && workspace ? (
        <div className="srp-cockpit-scroll">
          <div className="srp-panel-muted" style={{ marginBottom: 8 }}>{workspace.relativeDir}/</div>
          {wsFiles.length === 0 ? (
            <div className="srp-empty-card">暂无目录文件</div>
          ) : (
            <div className="srp-file-list">
              {wsFiles.map((f) => {
                const shortName = f.relativePath.startsWith(workspace.relativeDir + "/")
                  ? f.relativePath.slice(workspace.relativeDir.length + 1)
                  : f.relativePath;
                return (
                  <div key={f.relativePath} className="srp-file-row">
                    <button
                      type="button"
                      className="srp-file-main"
                      onClick={() => onOpenFile(f.relativePath)}
                    >
                      {/\.(md|markdown)$/i.test(shortName) ? <FileTextIcon size={14} /> : <FileIcon size={14} />}
                      <span className="srp-file-path" title={f.relativePath}>{shortName}</span>
                    </button>
                    <button type="button" className="srp-mini-btn" onClick={() => onOpenFile(f.relativePath)}>
                      打开
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        <>
          {preview.kind === "image" && preview.variants && preview.variants.length > 1 && (
            <div className="srp-variant-bar">
              {preview.variants.map((v) => (
                <button
                  key={v.name}
                  type="button"
                  className={`srp-ghost-btn ${v.path === imagePath ? "is-active" : ""}`}
                  onClick={() => v.path && setImagePath(v.path)}
                >
                  {v.name}{v.primary ? " · 主图" : ""}
                </button>
              ))}
            </div>
          )}
          {preview.kind === "pdf" ? (
            <PdfReader
              key={preview.page ?? 1}
              path={preview.path}
              initialPage={preview.page ?? 1}
              onPageChange={page => setPdf(old => old?.source === preview && old.page === page ? old : { source: preview, page })}
              active
              title={preview.title}
              className="db-run-pdf"
              src={"dashbear-run-pdf://document/?" + new URLSearchParams({ topic: topic.id, path: preview.path, v: String(refreshToken) })}
            />
          ) : preview.kind === "image" ? (
            <div className="srp-artifact-img-wrap">
              {preview.subtitle && <div className="srp-empty-card" style={{ width: "100%" }}>{preview.subtitle}</div>}
              <ImageReader src={topicImageUrl(topic.id, imagePath || preview.path)} alt={preview.title} />
            </div>
          ) : (
            <div className="srp-detail-scroll" ref={markdownRoot}>
              {preview.subtitle && <div className="srp-empty-card" style={{ marginBottom: 12 }}>{preview.subtitle}</div>}
              <TopicMarkdown
                workspaceRoot={topic.workspaceRoot}
                path={preview.path || `${item.pluginId}/preview.md`}
                topicId={topic.id}
                text={mdText || "正在读取内容…"}
                visible
                follow={(e) => {
                  const href = clickedMarkdownHref(e);
                  if (href) requestLink({ topicId: topic.id, href, workspaceRoot: topic.workspaceRoot, docPath: preview.path || "" });
                }}
              />
            </div>
          )}
        </>
      )}
    </div>
  );
}
