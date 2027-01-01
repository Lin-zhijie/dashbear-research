import { windows, winItem, useWindows } from "../../windows/manager.js";
import { WindowGrip } from "../../windows/controls.js";
import { pluginLabel } from "../../plugin-labels.js";
import { usePaneWidth } from "./pane-width.js";
import React, { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ImageReader, MarkdownReader, PdfReader, TextReader, prepareMarkdown } from "@dashbear/document-kit";
import { clickedMarkdownHref } from "@dashbear/document-kit/markdown";
import { usePaneSurface, usePaneTarget, useReadingHeading } from "./PaneLocation.js";
import type { ChatSession } from "../../chat-types.js";
import type { RunFileItem, TopicRecord } from "../../types.js";
import {
  ActivityIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
  FileIcon,
  FileTextIcon,
  FolderIcon,
  GitBranchIcon,
  ListChecksIcon,
  OverviewIcon,
  RefreshIcon,
  SparklesIcon,
  TerminalIcon,
  UsersIcon,
} from "../../icons.js";
import { requestLink } from "../../links.js";
import { revealAnchor } from "../../document-link.js";
import { dirty, sessionEditableFilesFor } from "../file-editors.js";
import { RoleIcon } from "../RoleUI.js";
import { topicImageUrl, TopicMarkdown, useTopicImages } from "../TopicMarkdown.js";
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
import { runTime } from "../../task-requests.js";
import { ExpandedPreview, HtmlReader } from "../interactive/InlinePreview.js";
import { htmlFile, previewKey } from "../interactive/preview.js";

const TopicFilesView = lazy(() => import("../TopicFilesView.js").then((m) => ({ default: m.TopicFilesView })));
const TopicDocxViewer = lazy(() => import("../TopicDocxViewer.js"));
const BrowserPanels = lazy(() => import("../browser/BrowserPanels.js"));
const BrowserTools = lazy(() => import("../browser/BrowserTools.js"));

export type { PaneTab };

interface Props {
  active: boolean;
  primarySession?: boolean;
  topic: TopicRecord;
  session: Pick<ChatSession, "sessionId" | "linkedRuns">;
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

function runTypeLabel(type?: string): { text: string; cls: string } {
  if (type === "change") return { text: "变更", cls: "is-change" };
  if (type === "explore") return { text: "探索", cls: "is-explore" };
  return { text: "日常", cls: "" };
}

export interface BoardRunItem {
  id: string;
  title: string;
  goal: string;
  runType: string;
  progressSummary: string;
  updatedAt?: string;
  createdAt?: string;
  totalPatches: number;
  appliedPatches: number;
  workspaceState?: string;

}

export function normalizeBoardRunItem(item: any): BoardRunItem | null {
  const run = item?.run ?? item;
  if (!run?.id) return null;
  const progressSummary =
    item?.progress?.summary ||
    item?.summary?.progress?.summary ||
    run.progressSummary ||
    "";
  const patchesObj = item?.patches ?? item?.summary?.patches;
  const totalPatches = Number(run.patchCount ?? patchesObj?.total ?? 0);
  const appliedPatches = Number(patchesObj?.applied ?? 0);
  const workspaceState =
    item?.workspace?.state ||
    item?.summary?.workspace?.state ||
    run.candidateStatus ||
    undefined;
  return {
    id: String(run.id),
    title: String(run.title || run.slug || run.id),
    goal: String(run.goal || ""),
    runType: String(run.runType || "daily"),
    progressSummary,
    updatedAt: run.lastActivityAt,
    createdAt: run.createdAt,
    totalPatches,
    appliedPatches,
    workspaceState,

  };
}

/** 提取并按活跃度排序当前课题内关联到指定 Run 的全部未归档会话（子会话/执行会话优先于主聊天）。 */
export function sessionsForRun(sessions: ChatSession[], runId: string): ChatSession[] {
  if (!runId || !Array.isArray(sessions) || sessions.length === 0) return [];
  const matched = sessions.filter((s) => {
    if (s.archived) return false;
    return (
      s.currentRunId === runId ||
      s.runId === runId ||
      s.linkedRunId === runId ||
      (Array.isArray(s.runIds) && s.runIds.includes(runId)) ||
      (Array.isArray(s.linkedRuns) && s.linkedRuns.some((r) => r.id === runId))
    );
  });
  const rank = (s: ChatSession) => {
    const statusScore = s.status === "replying" ? 0 : s.status === "needs_you" ? 1 : 2;
    const roleScore = s.role === "subchat" ? 0 : s.role === "worker" ? 1 : 2;
    return statusScore * 10 + roleScore;
  };
  return matched.sort((a, b) => rank(a) - rank(b) || compareWorkersStable(a, b));
}

function sessionPrimaryRunId(s: ChatSession): string | undefined {
  return s.currentRunId || s.runId || s.linkedRunId || s.runIds?.[0] || s.linkedRuns?.[0]?.id;
}

function sessionStateMeta(s: ChatSession): { text: string; cls: string } {
  const st = sessionDisplayState(s);
  return { text: st.label, cls: st.cls };
}


type CockpitTab = SessionPaneSnapshot["runTab"];
type DrillNavigation = {
  tab: CockpitTab;
  setTab: (next: CockpitTab) => void;
  anchor?: { value: string };
};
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
  const { tab, openTabs, bottomTab, splitRatio, fileTreeOpen, selectedRunId, runDocPath, artifacts, shellId, pages } = view;
  const filePath = editors.tabs.some(t => t.path === view.filePath) ? view.filePath : editors.tabs[0]?.path ?? "";
  const [newTab, setNewTab] = useState(false);
  const picking = !tab || newTab;
  const [fileAnchor, setFileAnchor] = useState<{ seq: number; value: string }>();
  const [fileRevealSeq, setFileRevealSeq] = useState(0);
  const [runAnchor, setRunAnchor] = useState<{ value: string }>();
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
  const focusBottom = useRef(false);
  const bottomPanel = useRef<HTMLDivElement>(null);
  React.useLayoutEffect(() => {
    if (!open) setNewTab(false);
    if (focusBottom.current) {
      focusBottom.current = false;
      bottomPanel.current?.focus({ preventScroll: true });
    }
  }, [open, view]);

  // Links and page navigation both reveal an existing target in place.
  // Only an explicit tab click swaps an already visible lower pane.
  const reveal = useCallback((id: PaneTab, patch: Partial<SessionPaneSnapshot> = {}) => {
    const current = getSessionPaneSnapshot(topic.id, sessionId);
    focusBottom.current = current.bottomTab === id;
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
      reveal("board", { selectedRunId: null });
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
      case "run":
        setRunAnchor(req.anchor ? { value: req.anchor } : undefined);
        reveal("board", { selectedRunId: req.runId, runDocPath: req.path || "README.md", runTab: req.path ? "doc" : "overview" });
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
        <RunBoardTab
          topic={topic}
          currentSessionId={session.sessionId}
          sessions={sessions}
          linkedRuns={(session.linkedRuns ?? []).map((r) => r.id)}
          selectedRunId={selectedRunId}
          docPath={runDocPath}
          drill={{ tab: view.runTab, setTab: runTab => { setRunAnchor(undefined); update({ runTab }); }, anchor: runAnchor }}
          refreshToken={refreshToken + boardSeq}
          onSelectRun={(id, initialTab = "overview") => {
            setRunAnchor(undefined);
            update({ selectedRunId: id, runDocPath: "README.md", runTab: initialTab });
          }}
          onSelectDoc={path => { setRunAnchor(undefined); update({ runDocPath: path }); }}
          onSelectSession={onSelectSession}
          onRefresh={() => setBoardSeq((n) => n + 1)}
          onOpenRunPage={onOpenRunPage}
          onOpenFile={openFile}
          onNotify={onNotify}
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
          onOpenPluginPage={() => onOpenPluginPage(art)}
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
                  ref={bottomPanel} tabIndex={-1} role="region"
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

/* ── 子视图 1：智能任务调度看板 + 实时子会话动工实况 ── */
function RunBoardTab({
  topic,
  currentSessionId,
  sessions,
  linkedRuns,
  selectedRunId,
  docPath,
  drill,
  refreshToken,
  onSelectRun,
  onSelectDoc,
  onSelectSession,
  onRefresh,
  onOpenRunPage,
  onOpenFile,
  onNotify,
}: {
  topic: TopicRecord;
  currentSessionId: string;
  sessions: ChatSession[];
  linkedRuns: string[];
  selectedRunId: string | null;
  docPath: string;
  drill: DrillNavigation;
  refreshToken: number;
  onSelectRun: (runId: string | null, initialTab?: CockpitTab) => void;
  onSelectDoc: (path: string) => void;
  onSelectSession?: (sessionId: string, anchor?: string) => void;
  onRefresh: () => void;
  onOpenRunPage: (runId: string, docPath?: string) => void;
  onOpenFile: (path: string, anchor?: string) => void;
  onNotify: (message: string, error?: boolean) => void;
}) {
  const [runs, setRuns] = useState<BoardRunItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [totals, setTotals] = useState<{ total?: number; recent?: number }>({});
  const [expandedWorkers, setExpandedWorkers] = useState<Record<string, boolean>>({});

  useEffect(() => {
    let alive = true;
    setLoading(true);
    void window.dashbear.listRuns({topicId:topic.id, limit:40}).then(res => {
      if (!alive) return;
      setRuns(res.items.map(normalizeBoardRunItem).filter(Boolean));
      setTotals(res.stats);
    }).catch(() => {
      if (alive) setTotals({});
    }).finally(() => {
      if (!alive) return;
      setLoading(false);
    });
    return () => {
      alive = false;
    };
  }, [topic.id, refreshToken]);

  if (selectedRunId) {
    return (
      <RunDrillDown
        key={selectedRunId}
        topic={topic}
        runId={selectedRunId}
        currentSessionId={currentSessionId}
        sessions={sessions}
        docPath={docPath}
        drill={drill}
        refreshToken={refreshToken}
        onBack={() => onSelectRun(null)}
        onSelectDoc={onSelectDoc}
        onSelectSession={onSelectSession}
        onRefreshBoard={onRefresh}
        onOpenRunPage={(doc) => onOpenRunPage(selectedRunId, doc ?? docPath)}
        onOpenFile={onOpenFile}
        onNotify={onNotify}
      />
    );
  }

  const linkedSet = new Set(linkedRuns);
  const runById = new Map(runs.map((r) => [r.id, r]));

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

  const renderCard = (run: BoardRunItem) => {
    const typeInfo = runTypeLabel(run.runType);
    const isLinked = linkedSet.has(run.id);
    const summaryText = run.progressSummary || run.goal || "";
    const workers = sessionsForRun(sessions, run.id);
    const hasReplying = workers.some((w) => {
      const k = sessionDisplayState(w).kind;
      return k === "running" || k === "asking_bot";
    });
    const hasNeedsYou = workers.some((w) => sessionDisplayState(w).needsUserAttention);

    return (
      <div
        key={run.id}
        role="button"
        tabIndex={0}
        className={[
          "srp-run-card",
          hasNeedsYou ? "is-warn" : "",
          hasReplying ? "is-live" : "",
          isLinked ? "is-linked" : "",
        ].filter(Boolean).join(" ")}
        onClick={() => onSelectRun(run.id, "overview")}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onSelectRun(run.id, "overview");
          }
        }}
      >
        <div className="srp-run-top">
          {hasReplying && <span className="srp-pulse" title="有子会话正在此任务动工" />}
          {!hasReplying && (hasNeedsYou) && <span className="srp-dot-warn" />}
          <span className="srp-run-name" title={run.title}>{run.title}</span>
          <span className="srp-run-time">{relativeTime(run.updatedAt || run.createdAt)}</span>
          <ChevronRightIcon size={13} className="srp-run-arrow" />
        </div>

        {summaryText && <div className="srp-run-summary">{summaryText}</div>}

        <div className="srp-run-tags">
          <span className={`srp-chip ${typeInfo.cls}`}>{typeInfo.text}</span>
          {run.totalPatches > 0 && <span className="srp-chip">Patch {run.totalPatches}</span>}
          {run.workspaceState === "prepared" && <span className="srp-chip is-worktree">worktree</span>}
          {isLinked && <span className="srp-chip is-linked">当前会话</span>}
        </div>

        {workers.length > 0 && (() => {
          const ordered = [...workers].sort((a, b) => {
            const rank = (w: ChatSession) =>
              w.status === "needs_you" ? 0 : w.status === "replying" ? 1 : w.sessionId === currentSessionId ? 2 : 3;
            return rank(a) - rank(b) || compareWorkersStable(a, b);
          });
          const liveOrSelf = ordered.filter(
            (w) => w.status === "needs_you" || w.status === "replying" || w.sessionId === currentSessionId,
          );
          const cap = Math.max(3, liveOrSelf.length + 2);
          const expanded = !!expandedWorkers[run.id];
          const shown = expanded ? ordered : ordered.slice(0, cap);
          const hiddenCount = ordered.length - shown.length;
          return (
            <div className="srp-card-workers" onClick={(e) => e.stopPropagation()}>
              {shown.map((w) => {
                const st = sessionStateMeta(w);
                const isSelf = w.sessionId === currentSessionId;
                return (
                  <button
                    key={w.sessionId}
                    type="button"
                    className={`srp-worker-pill ${st.cls} ${isSelf ? "is-self" : ""}`}
                    title={`${w.title} · ${st.text}${w.assignment ? `\n任务：${w.assignment}` : ""}`}
                    onClick={() => onSelectSession?.(w.sessionId)}
                  >
                    <RoleIcon icon={w.roleIcon} name={w.roleName} size={14} />
                    <span className="srp-worker-name">{w.title}</span>
                    <span className={`srp-worker-state ${st.cls}`}>
                      <i />
                      {sessionDisplayState(w).kind === "idle" ? (isSelf ? "当前" : st.text) : st.text}
                    </span>
                  </button>
                );
              })}
              {hiddenCount > 0 && (
                <button
                  type="button"
                  className="srp-worker-more"
                  onClick={() => setExpandedWorkers((prev) => ({ ...prev, [run.id]: true }))}
                >
                  +{hiddenCount} 更多
                </button>
              )}
              {expanded && ordered.length > cap && (
                <button
                  type="button"
                  className="srp-worker-more"
                  onClick={() => setExpandedWorkers((prev) => ({ ...prev, [run.id]: false }))}
                >
                  收起
                </button>
              )}
            </div>
          );
        })()}
      </div>
    );
  };

  const renderSectionHead = (label: string, count: number, dotCls: string) => (
    <div className="srp-section-head">
      <span className={`srp-section-dot ${dotCls}`} />
      <span className="srp-section-label">{label}</span>
      <span className="srp-section-count">{count}</span>
      <span className="srp-section-line" />
    </div>
  );

  return (
    <div className="srp-board" data-testid="session-run-board">
      {/* 顶部任务调度头卡 + 可交互筛选统计 */}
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
              title="刷新任务看板"
              aria-label="刷新任务看板"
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

      {/* 待用户决策事项：直接置顶在右侧任务栏，点击直跳对应决策卡片 */}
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

      {/* 实时动工雷达：展示当前所有正在执行或等你确认的会话与所属 Run */}
      {liveWorkingSessions.length > 0 && (
        <section className="srp-radar" aria-label="实时动工会话">
          <div className="srp-radar-head">
            <ActivityIcon size={13} />
            <span>正在动工</span>
            <span className="srp-section-count">{liveWorkingSessions.length}</span>
          </div>
          <div className="srp-radar-list">
            {liveWorkingSessions.map((s) => {
              const st = sessionStateMeta(s);
              const targetRunId = sessionPrimaryRunId(s);
              const boundRun = targetRunId ? runById.get(targetRunId) : undefined;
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
                        {boundRun ? `在「${boundRun.title}」` : s.assignment || providers[s.provider]}
                      </span>
                    </div>
                    <span className={`srp-worker-state ${st.cls}`}>
                      <i />
                      {st.text}
                    </span>
                  </button>
                  {boundRun && (
                    <button
                      type="button"
                      className="srp-radar-run-btn"
                      title={`打开任务：${boundRun.title}`}
                      onClick={() => onSelectRun(boundRun.id, "overview")}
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

      <details className="srp-recent">
        <summary>最近任务{loading ? " · 正在同步…" : ""}</summary>
        <section className="srp-section">
          {runs.map(renderCard)}
          {!loading && !runs.length && <div className="srp-empty-card">{totals.total === 0 ? "暂无任务" : "暂时无法读取任务"}</div>}
        </section>
      </details>
      <TopicPaneOutlet page="overview" />
    </div>
  );
}

/* ── 子视图 1B：Run 智能驾驶舱（总览 / 报告 / Patch / 文件） ── */
function RunDrillDown({
  topic,
  runId,
  currentSessionId,
  sessions,
  docPath,
  drill,
  refreshToken,
  onBack,
  onSelectDoc,
  onSelectSession,
  onRefreshBoard,
  onOpenRunPage,
  onOpenFile,
  onNotify,
}: {
  topic: TopicRecord;
  runId: string;
  currentSessionId: string;
  sessions: ChatSession[];
  docPath: string;
  drill: DrillNavigation;
  refreshToken: number;
  onBack: () => void;
  onSelectDoc: (path: string) => void;
  onSelectSession?: (sessionId: string) => void;
  onRefreshBoard: () => void;
  onOpenRunPage: (doc?: string) => void;
  onOpenFile: (path: string, anchor?: string) => void;
  onNotify: (message: string, error?: boolean) => void;
}) {
  const { tab, setTab, anchor } = drill;
  const documentRoot = useRef<HTMLDivElement>(null);
  const [detail, setDetail] = useState<any>(null);
  const [progressDoc, setProgressDoc] = useState<any>(null);
  const [files, setFiles] = useState<RunFileItem[]>([]);
  const [readError, setReadError] = useState("");
  const [docObj, setDocObj] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [localSeq, setLocalSeq] = useState(0);
  const [expandedPatchId, setExpandedPatchId] = useState<string | null>(null);
  const [patchDiffs, setPatchDiffs] = useState<Record<string, string>>({});
  const [patchBusy, setPatchBusy] = useState<string | null>(null);

  useEffect(() => {
    if (tab === "doc" && anchor && docObj?.relativePath === docPath) {
      revealAnchor(documentRoot.current, anchor.value, onNotify);
    }
  }, [anchor, docPath, docObj, tab, onNotify]);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setReadError("");
    void window.dashbear.getRun(runId).then(res => {
      if (!alive) return;
      if (res?.run?.topicId !== topic.id || res?.run?.id !== runId) throw Error("任务不属于当前课题");
      setDetail(res);
    }).catch(error => {
      if (alive) { setDetail(null); setReadError(error instanceof Error ? error.message : String(error)); }
    }).finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [runId, topic.id, refreshToken, localSeq]);

  useEffect(() => {
    const directoryPath = detail?.run?.directoryPath;
    if (!directoryPath || (tab !== "overview" && tab !== "files")) return;
    let alive = true;
    // 只在文件页读取整棵目录。概览中的证据和进展分别到达，不阻塞正文。
    const scope = {runId, directoryPath};
    void window.dashbear.listRunFiles({...scope, recursive:true, folder: tab === "overview" ? "evidence" : ""})
      .then(items => {
        if (alive) setFiles(items.filter(item => !item.directory));
      }).catch(() => { if (alive) setFiles([]); });
    if (tab === "overview") {
      void window.dashbear.readRunDocument({...scope, relativePath:"progress.json"}).then(doc => {
        if (alive) setProgressDoc(typeof doc?.content === "string" ? JSON.parse(doc.content) : null);
      }).catch(() => { if (alive) setProgressDoc(null); });
    }
    return () => { alive = false; };
  }, [runId, detail, tab]);

  useEffect(() => {
    if (!detail?.run || tab !== "doc") return;
    let alive = true;
    void window.dashbear
      .readRunDocument({ runId, relativePath: docPath, directoryPath: detail.run.directoryPath })
      .then((doc) => {
        if (alive) setDocObj(doc);
      })
      .catch(() => {
        if (alive) setDocObj(null);
      });
    return () => {
      alive = false;
    };
  }, [runId, docPath, detail?.run?.directoryPath, refreshToken, localSeq, tab]);

  const run = detail?.run;
  const summary = detail?.summary;
  const runFolder = String(run?.relativeDirectory ?? "").replaceAll("\\", "/").replace(/\/+$/, "");
  const markdownPath = [runFolder, docObj?.relativePath ?? docPath].filter(Boolean).join("/");
  const heading = useReadingHeading(documentRoot,
    tab === "doc" && docObj?.kind === "markdown" ? markdownPath : undefined, docObj);
  const [pageMark, markPage] = useState<{ path: string; page: number }>();
  usePaneTarget(topic.id, "board", true, {
    title: run?.title, key: runId, path: tab === "doc" && run?.id === runId ? markdownPath : undefined,
    anchor: tab === "patches" ? "补丁 " + (expandedPatchId || "列表") : tab === "files" ? "文件列表"
      : tab === "overview" ? "任务总览" : docObj?.kind === "pdf" && pageMark?.path === markdownPath
        ? "第 " + pageMark.page + " 页" : heading || docPath,
  });
  const markdownText = docObj?.kind === "markdown" ? (docObj.content ?? "") : "";
  const prepared = useMemo(
    () => prepareMarkdown(markdownText, markdownPath, topic.workspaceRoot),
    [markdownText, markdownPath, topic.workspaceRoot],
  );
  const loadImage = useTopicImages(topic.id, refreshToken);
  const patches: any[] = Array.isArray(detail?.patches) ? detail.patches : [];
  const workers = useMemo(() => sessionsForRun(sessions, runId), [sessions, runId]);
  const typeInfo = runTypeLabel(run?.runType);

  const visibleFiles = useMemo(() => {
    const filtered = files.filter((f) => !["run.json", "contract.json", "progress.json"].includes(f.relativePath));
    const rank = (p: string) =>
      p === "README.md" ? 0 : p.startsWith("evidence/") ? 1 : p.startsWith("patches/") ? 3 : 2;
    return filtered.sort((a, b) => rank(a.relativePath) - rank(b.relativePath) || a.relativePath.localeCompare(b.relativePath));
  }, [files]);

  const evidenceFiles = useMemo(
    () => visibleFiles.filter((f) => f.relativePath.startsWith("evidence/")),
    [visibleFiles],
  );

  const handleClick: React.MouseEventHandler = (e) => {
    const href = clickedMarkdownHref(e);
    if (!href) return;
    if (/^(?:https?|dashbear):/i.test(href)) {
      requestLink({ topicId: topic.id, href, workspaceRoot: topic.workspaceRoot, docPath: markdownPath });
      return;
    }
    const [rawPath, anchor] = href.split("#");
    if (!rawPath) return;
    const base = markdownPath.includes("/") ? markdownPath.slice(0, markdownPath.lastIndexOf("/")) : "";
    const parts = (base ? `${base}/${rawPath}` : rawPath).replaceAll("\\", "/").split("/");
    const resolved: string[] = [];
    for (const p of parts) {
      if (!p || p === ".") continue;
      if (p === "..") resolved.pop();
      else resolved.push(p);
    }
    const rel = resolved.join("/");
    if (runFolder && rel.startsWith(runFolder + "/")) {
      onSelectDoc(rel.slice(runFolder.length + 1));
    } else if (rel) {
      onOpenFile(rel, anchor);
    }
  };

  async function togglePatchDiff(patch: any) {
    if (expandedPatchId === patch.id) {
      setExpandedPatchId(null);
      return;
    }
    setExpandedPatchId(patch.id);
    if (patchDiffs[patch.id] !== undefined || !run) return;
    const normRunDir = String(run.directoryPath || "").replaceAll("\\", "/").replace(/\/+$/, "");
    const normPatchPath = String(patch.patchPath || "").replaceAll("\\", "/");
    let rel = normPatchPath;
    if (normRunDir && normPatchPath.toLowerCase().startsWith(`${normRunDir.toLowerCase()}/`)) {
      rel = normPatchPath.slice(normRunDir.length + 1);
    } else {
      const idx = normPatchPath.lastIndexOf("/patches/");
      rel = idx !== -1 ? normPatchPath.slice(idx + 1) : `patches/${normPatchPath.split("/").pop() ?? ""}`;
    }
    try {
      const doc = await window.dashbear.readRunDocument({ runId, relativePath: rel, directoryPath: run.directoryPath });
      setPatchDiffs((prev) => ({ ...prev, [patch.id]: typeof doc?.content === "string" ? doc.content : "" }));
    } catch {
      setPatchDiffs((prev) => ({ ...prev, [patch.id]: "" }));
    }
  }

  async function runPatchOp(patchId: string, op: "validate" | "apply" | "reverse") {
    if (patchBusy) return;
    setPatchBusy(`${patchId}:${op}`);
    try {
      if (op === "validate") {
        const res = await window.dashbear.validatePatch({ runId, patchId });
        const ok = res?.validation?.valid !== false;
        onNotify(ok ? "Patch 校验通过" : "Patch 校验发现冲突或漂移", !ok);
      } else if (op === "apply") {
        await window.dashbear.applyPatch({ runId, patchId });
        onNotify("已应用 Patch 到正式工作区");
      } else {
        await window.dashbear.reversePatch({ runId, patchId, reason: "从任务驾驶舱撤销回退 Patch" });
        onNotify("已回退该 Patch");
      }
      setLocalSeq((n) => n + 1);
      onRefreshBoard();
    } catch (e) {
      onNotify(e instanceof Error ? e.message : String(e), true);
    } finally {
      setPatchBusy(null);
    }
  }

  const completedItems: string[] = Array.isArray(progressDoc?.completed) ? progressDoc.completed : [];
  const inProgressItems: string[] = Array.isArray(progressDoc?.inProgress) ? progressDoc.inProgress : [];
  const nextStepItems: string[] = Array.isArray(progressDoc?.nextSteps) ? progressDoc.nextSteps : [];
  const claims: any[] = Array.isArray(progressDoc?.claims) ? progressDoc.claims : [];
  const hasSteps = completedItems.length + inProgressItems.length + nextStepItems.length > 0;
  const latestSummary = progressDoc?.summary || summary?.progress?.summary || "";

  return (
    <div className="srp-detail" data-testid="session-run-detail">
      {/* 顶栏：返回 + 标题 + 任务页直达 */}
      <div className="srp-detail-bar">
        <button type="button" className="srp-ghost-btn" onClick={onBack}>
          <ArrowLeftIcon size={13} />看板
        </button>
        <span className="srp-detail-title" title={run?.title}>{run?.title || (readError ? "任务不可用" : "正在读取任务…")}</span>
        {run && <span className={`srp-chip ${typeInfo.cls}`}>{typeInfo.text}</span>}
        <button type="button" className="srp-icon-btn" title="在完整任务页打开" aria-label="在完整任务页打开" onClick={() => onOpenRunPage()}>
          <ExternalLinkIcon size={13} />
        </button>
      </div>

      {readError && <div className="srp-empty-card" role="alert">{readError}</div>}
      {/* 4 页签分段驾驶舱导航 */}
      <div className="srp-cockpit-nav" role="tablist" aria-label="任务驾驶舱视图">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "overview"}
          className={`srp-cockpit-tab ${tab === "overview" ? "is-active" : ""}`}
          onClick={() => setTab("overview")}
        >
          <OverviewIcon size={13} />
          <span>总览</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "doc"}
          className={`srp-cockpit-tab ${tab === "doc" ? "is-active" : ""}`}
          onClick={() => setTab("doc")}
        >
          <FileTextIcon size={13} />
          <span>报告</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "patches"}
          className={`srp-cockpit-tab ${tab === "patches" ? "is-active" : ""}`}
          onClick={() => setTab("patches")}
        >
          <GitBranchIcon size={13} />
          <span>Patch</span>
          {patches.length > 0 && (
            <span className="srp-cockpit-badge">{patches.length}</span>
          )}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "files"}
          className={`srp-cockpit-tab ${tab === "files" ? "is-active" : ""}`}
          onClick={() => setTab("files")}
        >
          <FolderIcon size={13} />
          <span>文件</span>
          {tab === "files" && visibleFiles.length > 0 && <span className="srp-cockpit-badge">{visibleFiles.length}</span>}
        </button>
      </div>

      {/* ── Tab 1: 智能总览驾驶舱 ── */}
      {tab === "overview" && (
        <div className="srp-cockpit-scroll">
          {loading && !detail ? (
            <div className="srp-empty-card">正在加载任务驾驶舱…</div>
          ) : (
            <>
              {run && <div className="srp-run-stats">
                最近活动 {runTime(run.lastActivityAt, true)} · 创建于 {runTime(run.createdAt, true)}
              </div>}

              {/* ② 正在此任务动工的会话（子会话可见化 + 一键直达） */}
              <div className="srp-panel">
                <div className="srp-panel-head">
                  <UsersIcon size={13} />
                  <span>动工会话</span>
                  <span className="srp-section-count">{workers.length}</span>
                </div>
                {workers.length === 0 && claims.length === 0 ? (
                  <div className="srp-panel-muted">当前暂无绑定到此任务的桌面会话</div>
                ) : (
                  <div className="srp-worker-cards">
                    {workers.map((w) => {
                      const st = sessionStateMeta(w);
                      const isSelf = w.sessionId === currentSessionId;
                      return (
                        <button
                          key={w.sessionId}
                          type="button"
                          className={`srp-worker-card ${st.cls} ${isSelf ? "is-self" : ""}`}
                          onClick={() => onSelectSession?.(w.sessionId)}
                        >
                          <div className="srp-worker-card-top">
                            <RoleIcon icon={w.roleIcon} name={w.roleName} size={20} />
                            <div className="srp-worker-card-info">
                              <span className="srp-worker-card-name">{w.title}</span>
                              <span className="srp-worker-card-sub">
                                {providers[w.provider]}{w.model ? ` · ${w.model}` : ""}
                              </span>
                            </div>
                            <span className={`srp-worker-state ${st.cls}`}>
                              <i />
                              {w.status === "idle" ? (isSelf ? "当前会话" : "待命") : st.text}
                            </span>
                          </div>
                          {w.assignment && <div className="srp-worker-card-task">{w.assignment}</div>}
                        </button>
                      );
                    })}
                    {claims.map((c: any, idx: number) => (
                      <div key={idx} className="srp-claim-row">
                        <span className="srp-pulse" />
                        <span>{c.owner || c.agent || "外部 Agent"}</span>
                        <span className="srp-claim-scope">{c.scope || c.summary || "协作中"}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* ③ 目标与最新进展 */}
              {(run?.goal || latestSummary) && (
                <div className="srp-panel">
                  <div className="srp-panel-head">
                    <ListChecksIcon size={13} />
                    <span>目标与进展</span>
                    {summary?.progress?.updatedAt && (
                      <span className="srp-panel-time">{relativeTime(summary.progress.updatedAt)}</span>
                    )}
                  </div>
                  {run?.goal && (
                    <div className="srp-brief-block">
                      <span className="srp-brief-label">目标</span>
                      <p className="srp-brief-text">{run.goal}</p>
                    </div>
                  )}
                  {latestSummary && (
                    <div className="srp-brief-block">
                      <span className="srp-brief-label">最新进展</span>
                      <p className="srp-brief-text is-strong">{latestSummary}</p>
                    </div>
                  )}
                </div>
              )}

              {/* ④ 结构化进度节点（若有） */}
              {hasSteps && (
                <div className="srp-panel">
                  <div className="srp-panel-head">
                    <ActivityIcon size={13} />
                    <span>执行清单</span>
                  </div>
                  <div className="srp-steps-list">
                    {inProgressItems.map((item, i) => (
                      <div key={`ip-${i}`} className="srp-step-item is-active">
                        <span className="srp-pulse" />
                        <span>{typeof item === "string" ? item : JSON.stringify(item)}</span>
                      </div>
                    ))}
                    {nextStepItems.map((item, i) => (
                      <div key={`ns-${i}`} className="srp-step-item is-next">
                        <span className="srp-step-ring" />
                        <span>{typeof item === "string" ? item : JSON.stringify(item)}</span>
                      </div>
                    ))}
                    {completedItems.map((item, i) => (
                      <div key={`dn-${i}`} className="srp-step-item is-done">
                        <span className="srp-step-check">✓</span>
                        <span>{typeof item === "string" ? item : JSON.stringify(item)}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}


              {/* ⑥ 关键产物快捷入口 */}
              <div className="srp-panel">
                <div className="srp-panel-head">
                  <FolderIcon size={13} />
                  <span>产物与证据</span>
                </div>
                <div className="srp-quick-deck">
                  <button
                    type="button"
                    className="srp-deck-item"
                    onClick={() => {
                      onSelectDoc("README.md");
                      setTab("doc");
                    }}
                  >
                    <FileTextIcon size={14} />
                    <span className="srp-deck-name">README.md</span>
                    <span className="srp-deck-meta">任务报告</span>
                  </button>
                  {evidenceFiles.slice(0, 4).map((f) => (
                    <button
                      key={f.relativePath}
                      type="button"
                      className="srp-deck-item"
                      onClick={() => {
                        onSelectDoc(f.relativePath);
                        setTab("doc");
                      }}
                    >
                      <FileIcon size={14} />
                      <span className="srp-deck-name">{f.relativePath.replace(/^evidence\//, "")}</span>
                      <span className="srp-deck-meta">证据</span>
                    </button>
                  ))}
                  {patches.length > 0 && (
                    <button type="button" className="srp-deck-item" onClick={() => setTab("patches")}>
                      <GitBranchIcon size={14} />
                      <span className="srp-deck-name">{patches.length} 个 Patch</span>
                    </button>
                  )}
                </div>
              </div>

              {/* ⑦ 底部快捷闭环操作 */}
                      <button type="button" className="srp-ghost-btn" onClick={() => setTab("doc")}>
                        <FileTextIcon size={12} />阅读完整报告
                      </button>
            </>
          )}
        </div>
      )}

      {/* ── Tab 2: 报告与文档阅读（已修复 UTF-8 BOM 首行标题） ── */}
      {tab === "doc" && (
        <>
          <div className="srp-detail-subbar">
            {visibleFiles.length > 1 ? (
              <select
                className="srp-select"
                aria-label="切换任务文档"
                value={docPath}
                onChange={(e) => onSelectDoc(e.target.value)}
              >
                <option value="README.md">README.md</option>
                {visibleFiles
                  .filter((f) => f.relativePath !== "README.md")
                  .map((f) => (
                    <option key={f.relativePath} value={f.relativePath}>
                      {f.relativePath}
                    </option>
                  ))}
              </select>
            ) : (
              <span className="srp-doc-pill">{docPath}</span>
            )}
            {runFolder && (
              <button
                type="button"
                className="srp-ghost-btn"
                title="在右侧文件栏打开编辑"
                onClick={() => onOpenFile(`${runFolder}/${docPath}`)}
              >
                编辑
              </button>
            )}
          </div>
          <div className="srp-detail-scroll" ref={documentRoot}>
            {docObj?.kind === "pdf" ? (
              <PdfReader
                path={markdownPath}
                onPageChange={page => markPage(old => old?.page === page && old.path === markdownPath ? old : { path: markdownPath, page })}
                active
                className="db-run-pdf"
                title={docPath}
                src={"dashbear-run-pdf://document/?" + new URLSearchParams({ run: runId, path: docObj.relativePath })}
              />
            ) : docObj?.kind === "docx" ? (
              <Suspense fallback={<div className="srp-empty-card">正在载入 Word 文档…</div>}>
                <TopicDocxViewer runId={runId} path={docObj.relativePath} title={docPath} />
              </Suspense>
            ) : docObj?.kind === "markdown" && markdownText ? (
              <MarkdownReader
                workspaceRoot={topic.workspaceRoot}
                path={markdownPath}
                prepared={prepared}
                loadImage={loadImage}
                visible
                onClick={handleClick}
              />
            ) : docObj?.kind === "code" && htmlFile(markdownPath) && !docObj.truncated &&
                docObj.relativePath === docPath && run?.id === runId ? (
              <HtmlReader key={markdownPath} topicId={topic.id} html={docObj.content ?? ""} />
            ) : docObj?.kind === "code" ? (
              <TextReader text={docObj.content ?? ""} />
            ) : docObj?.kind === "image" ? (
              <ImageReader src={docObj.dataUrl || topicImageUrl(topic.id, markdownPath)} alt={docPath} />
            ) : (
              <div className="srp-empty-card">
                {docObj === null ? "该文档暂无内容或暂不可预览" : "正在加载文档…"}
              </div>
            )}
          </div>
        </>
      )}

      {/* ── Tab 3: Patch 校验 / Diff / 应用中心 ── */}
      {tab === "patches" && (
        <div className="srp-cockpit-scroll">
          {patches.length === 0 ? (
            <div className="srp-empty-card">当前任务暂无 Patch 记录</div>
          ) : (
            <div className="srp-patch-list">
              {patches.map((p: any) => {
                const expanded = expandedPatchId === p.id;
                const diffText = patchDiffs[p.id];
                const isApplied = p.status === "applied";
                const isReversed = p.status === "reversed";
                const statusText =
                  isApplied ? "已应用" : p.status === "validated" ? "已校验" : isReversed ? "已回退" : "待应用";
                const statusCls = isApplied ? "is-ok" : isReversed ? "" : "is-warn";
                return (
                  <div key={p.id} className="srp-patch-card">
                    <div className="srp-run-top">
                      <span className="srp-run-name" title={p.title}>{p.title || p.slug || p.id}</span>
                      <span className={`srp-chip ${statusCls}`}>{statusText}</span>
                    </div>
                    <div className="srp-run-tags">
                      <span className="srp-chip">
                        {Array.isArray(p.affectedPaths) ? `${p.affectedPaths.length} 个文件` : p.source}
                      </span>
                      <span className="srp-chip">{p.source === "candidate" ? "独立 Worktree" : "工作区补丁"}</span>
                      {p.updatedAt && <span className="srp-run-time">{relativeTime(p.updatedAt)}</span>}
                    </div>
                    <div className="srp-patch-ops">
                      <button type="button" className="srp-mini-btn" onClick={() => void togglePatchDiff(p)}>
                        {expanded ? "收起 Diff" : "查看 Diff"}
                      </button>
                      {!isApplied && !isReversed && (
                        <>
                          <button
                            type="button"
                            className="srp-mini-btn"
                            disabled={!!patchBusy}
                            onClick={() => void runPatchOp(p.id, "validate")}
                          >
                            {patchBusy === `${p.id}:validate` ? "校验中…" : "校验"}
                          </button>
                          <button
                            type="button"
                            className="srp-mini-btn is-primary"
                            disabled={!!patchBusy}
                            onClick={() => void runPatchOp(p.id, "apply")}
                          >
                            {patchBusy === `${p.id}:apply` ? "应用中…" : "应用落地"}
                          </button>
                        </>
                      )}
                      {isApplied && (
                        <button
                          type="button"
                          className="srp-mini-btn"
                          disabled={!!patchBusy}
                          onClick={() => void runPatchOp(p.id, "reverse")}
                        >
                          {patchBusy === `${p.id}:reverse` ? "回退中…" : "回退"}
                        </button>
                      )}
                    </div>
                    {expanded && (
                      <div className="srp-diff-box">
                        {diffText === undefined ? (
                          <span className="srp-panel-muted">正在读取 Diff…</span>
                        ) : !diffText ? (
                          <span className="srp-panel-muted">无可显示的 Diff 内容</span>
                        ) : (
                          <pre className="srp-diff-pre">
                            {diffText.split("\n").slice(0, 260).map((line, i) => {
                              const cls = line.startsWith("+") && !line.startsWith("+++")
                                ? "is-add"
                                : line.startsWith("-") && !line.startsWith("---")
                                  ? "is-del"
                                  : line.startsWith("@@")
                                    ? "is-hunk"
                                    : "";
                              return (
                                <span key={i} className={`srp-diff-line ${cls}`}>
                                  {line}
                                  {"\n"}
                                </span>
                              );
                            })}
                          </pre>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ── Tab 4: 任务文件浏览 ── */}
      {tab === "files" && (
        <div className="srp-cockpit-scroll">
          {visibleFiles.length === 0 ? (
            <div className="srp-empty-card">该任务目录下暂无文件</div>
          ) : (
            <div className="srp-file-list">
              {visibleFiles.map((f) => (
                <div key={f.relativePath} className="srp-file-row">
                  <button
                    type="button"
                    className="srp-file-main"
                    onClick={() => {
                      onSelectDoc(f.relativePath);
                      setTab("doc");
                    }}
                  >
                    {/\.(md|markdown)$/i.test(f.relativePath) ? <FileTextIcon size={14} /> : <FileIcon size={14} />}
                    <span className="srp-file-path" title={f.relativePath}>{f.relativePath}</span>
                  </button>
                  {runFolder && (
                    <button
                      type="button"
                      className="srp-mini-btn"
                      onClick={() => onOpenFile(`${runFolder}/${f.relativePath}`)}
                    >
                      编辑
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/* ── 子视图 3：嵌入课题终端 Tab ── */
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

/* ── 子视图 4：插件产物轻预览 + 档案 README + 工作区文件 Tab ── */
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
  onOpenPluginPage: () => void;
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
    key: item.key,
    path: show === "readme" ? workspace?.readmePath : show === "files" ? workspace?.relativeDir
      : preview.kind === "image" ? imagePath || preview.path : preview.path,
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
        <button type="button" className="srp-ghost-btn" onClick={onOpenPluginPage}>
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
